import {toBoolean} from 'mqtt-interfaces-core';

/**
 * The ports of a switch, from a device's `port_table` in stat/device — pure, no I/O.
 *
 * The API is not documented by Ubiquiti; the field names are the ones other open source clients read
 * (aiounifi's typed `port_table` and its recorded responses of a US-16-150W, a US-8 and a USW Flex
 * Mini). So nothing is taken for granted: a field that is missing or has another type than expected
 * is left out, and an entry without a usable `port_idx` (a USG's `wan`/`lan`) is not a port here.
 * PoE control is stricter: whatever is not as expected ends in an error, and nothing is written.
 */

const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const flag = (v) => (typeof v === 'boolean' ? v : undefined);

/** The PoE readings are strings ("53.78"), the speed is a number. */
function number(v) {
    if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) {
        return Number(v);
    }
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function compact(fields) {
    return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
}

export function isPort(entry) {
    return Boolean(entry) && typeof entry === 'object' && Number.isInteger(entry.port_idx) && entry.port_idx > 0;
}

/**
 * @param {object} raw a device from stat/device
 * @returns {Array<{index: number, name: string, items: object, mode: string | null, uplink?: boolean}>}
 *          `items`: the values below `device/<key>/port/<index>/`, `mode`: the PoE mode; an empty list
 *          when the device reports no ports
 */
export function readPorts(raw) {
    const ports = new Map();
    for (const entry of Array.isArray(raw && raw.port_table) ? raw.port_table : []) {
        if (!isPort(entry) || ports.has(entry.port_idx)) {
            continue;
        }
        const index = entry.port_idx;
        // the controller's ui shows a port without a name as "Port <n>"
        const name = text(entry.name) || `Port ${index}`;
        const up = flag(entry.up);
        const items = {
            ...(up !== undefined && {up}),
            details: compact({
                name,
                enabled: flag(entry.enable),
                speed: up === false ? 0 : number(entry.speed),
                full_duplex: flag(entry.full_duplex),
                uplink: flag(entry.is_uplink),
            }),
        };
        if (entry.port_poe === true) {
            items.poe = compact({
                mode: text(entry.poe_mode),
                active: flag(entry.poe_enable),
                good: flag(entry.poe_good),
                class: text(entry.poe_class),
                power: number(entry.poe_power),
                voltage: number(entry.poe_voltage),
                current: number(entry.poe_current),
            });
        }
        ports.set(index, {index, name, items, mode: poeMode(entry), uplink: flag(entry.is_uplink)});
    }
    return [...ports.values()];
}

/*
 * PoE control
 */

const POE_MODES = ['auto', 'pasv24', 'passthrough', 'off'];

/** The PoE mode a port is in, or null: not a PoE port, or a mode this adapter does not know. */
export function poeMode(entry) {
    return isPort(entry) && entry.port_poe === true && POE_MODES.includes(entry.poe_mode) ? entry.poe_mode : null;
}

export const isOn = (mode) => mode !== 'off' && POE_MODES.includes(mode);

/** PoE when neither the controller nor this adapter knows an earlier mode; never passive 24 V by guess. */
function defaultMode(caps) {
    if (Number.isInteger(caps) && caps & 3) {
        return 'auto';
    }
    return caps === 8 ? 'passthrough' : null;
}

/** The port of a freshly read device, or an error that says why nothing may be sent to the controller. */
function writablePort(raw, index) {
    if (!raw || raw.state !== 1) {
        throw new Error('the switch is not connected to the controller');
    }
    if (!Array.isArray(raw.port_table)) {
        throw new Error('the controller reports no ports for this device');
    }
    const found = raw.port_table.filter((p) => isPort(p) && p.port_idx === index);
    if (found.length !== 1) {
        throw new Error(found.length === 0 ? `no port ${index}` : `port ${index} is reported more than once`);
    }
    if (found[0].port_poe !== true) {
        throw new Error(`port ${index} has no PoE`);
    }
    if (poeMode(found[0]) === null) {
        throw new Error(`port ${index} has an unknown PoE mode: ${JSON.stringify(found[0].poe_mode)}`);
    }
    return found[0];
}

function refuseUplink(port) {
    // without its uplink the switch cannot be told to switch it on again
    if (port.is_uplink !== false) {
        throw new Error(
            `port ${port.port_idx} is ${port.is_uplink === true ? '' : 'possibly '}the uplink of the switch`,
        );
    }
}

/**
 * The `port_overrides` to write to switch the PoE of one port, or null when it already is as wanted.
 * The controller keeps the settings of all ports in this one array and takes it as a whole, so
 * everything else in it is passed on as it was read. Throws when the data is not as expected.
 *
 * @param {object} raw the device, read from the controller right before
 * @param {number} index port number
 * @param {boolean} on
 * @param {string} [earlier] the mode the port had before it was switched off
 * @returns {Array<object> | null}
 */
export function poeOverrides(raw, index, on, earlier) {
    const port = writablePort(raw, index);
    if (!on) {
        refuseUplink(port);
    }
    const overrides = raw.port_overrides;
    if (!Array.isArray(overrides)) {
        throw new Error('the controller reports no port_overrides for this device');
    }
    if (overrides.some((o) => !o || typeof o !== 'object' || Array.isArray(o))) {
        throw new Error('port_overrides has an unknown form');
    }
    const own = overrides.filter((o) => o.port_idx === index);
    if (own.length > 1 || overrides.some((o) => o.port_idx !== undefined && !Number.isInteger(o.port_idx))) {
        throw new Error('port_overrides has an unknown form');
    }
    const setting = own.length === 1 ? own[0].poe_mode : undefined;
    if (setting !== undefined && !POE_MODES.includes(setting)) {
        throw new Error(`port ${index} has an unknown PoE mode: ${JSON.stringify(setting)}`);
    }
    // the port table follows the setting with some delay: done only when both say so
    if (isOn(port.poe_mode) === on && (setting === undefined || isOn(setting) === on)) {
        return null;
    }
    const mode = on ? [setting, port.poe_mode, earlier].find(isOn) || defaultMode(port.poe_caps) : 'off';
    if (!mode) {
        throw new Error(`the earlier PoE mode of port ${index} is unknown, switch it on in the controller once`);
    }
    if (own.length === 1) {
        return overrides.map((o) => (o === own[0] ? {...o, poe_mode: mode} : o));
    }
    // a port without settings of its own: keep the port profile it is on
    const profile = text(port.portconf_id);
    return [...overrides, {port_idx: index, ...(profile && {portconf_id: profile}), poe_mode: mode}];
}

/** Throws unless the PoE of the port can be power-cycled now. */
export function checkPowerCycle(raw, index) {
    const port = writablePort(raw, index);
    refuseUplink(port);
    // the readings may lag behind a switch-off that was just written
    const own = Array.isArray(raw.port_overrides) ? raw.port_overrides.find((o) => o && o.port_idx === index) : null;
    if (port.poe_enable !== true || port.poe_mode === 'off' || (own && own.poe_mode === 'off')) {
        throw new Error(`port ${index} supplies no power`);
    }
}

/**
 * `set/device/<key>/port/<n>/poe_enabled` and `/power_cycle` → {key, port, action, on?}, or null for
 * any other topic. Throws on a port number or a payload that is not one.
 */
export function parsePortCommand(parts, value) {
    const [kind, key, level, index, action] = parts;
    if (
        parts.length !== 5 ||
        kind !== 'device' ||
        level !== 'port' ||
        !['poe_enabled', 'power_cycle'].includes(action)
    ) {
        return null;
    }
    if (!/^[1-9]\d{0,2}$/.test(index)) {
        throw new Error(`not a port number: ${index}`);
    }
    const on = ['boolean', 'number', 'string'].includes(typeof value) ? toBoolean(value) : undefined;
    if (on === undefined) {
        throw new Error(`not a boolean: ${JSON.stringify(value)}`);
    }
    if (action === 'power_cycle' && !on) {
        throw new Error('power_cycle takes true only');
    }
    return {key, port: Number(index), action, on};
}
