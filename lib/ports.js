/**
 * The ports of a switch, from a device's `port_table` in stat/device — pure, no I/O.
 *
 * The API is not documented by Ubiquiti; the field names are the ones other open source clients read
 * (aiounifi's typed `port_table` and its recorded responses of a US-16-150W, a US-8 and a USW Flex
 * Mini). So nothing is taken for granted: a field that is missing or has another type than expected
 * is left out, and an entry without a usable `port_idx` (a USG's `wan`/`lan`) is not a port here.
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
 * @returns {Array<{index: number, name: string, items: object}>} `items`: the values below
 *          `device/<key>/port/<index>/`; an empty list when the device reports no ports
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
        ports.set(index, {index, name, items});
    }
    return [...ports.values()];
}
