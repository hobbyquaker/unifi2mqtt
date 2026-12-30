/**
 * CPU, memory and temperatures of a device, from stat/device — pure, no I/O.
 *
 * `system-stats` carries percentages as strings ("5.7"). `general_temperature` is only a reading on
 * devices with `has_temperature`; some have `temperatures` ({name, type, value}) as well. A device that
 * is offline or has just started reports `system-stats: {}`. As with the ports, a field that is missing
 * or not a number is left out.
 */

/** A reading in one decimal; temperatures may be below zero. */
function reading(v) {
    const n = typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : undefined;
}

/**
 * @param {object} raw a device from stat/device
 * @returns {{cpu?: number, mem?: number, temperature?: number, temperatures?: Object<string, number>} | null}
 *          percent and °C, `temperatures` by the name of the sensor; null when the device reports nothing
 */
export function readSystem(raw) {
    const stats = raw['system-stats'] || {};
    const temperatures = new Map();
    for (const t of Array.isArray(raw.temperatures) ? raw.temperatures : []) {
        const name = t && (t.name || t.type);
        const value = t && reading(t.value);
        if (typeof name === 'string' && value !== undefined && !temperatures.has(name)) {
            temperatures.set(name, value);
        }
    }
    const values = {
        cpu: reading(stats.cpu),
        mem: reading(stats.mem),
        temperature: raw.has_temperature === false ? undefined : reading(raw.general_temperature),
        temperatures: temperatures.size > 0 ? Object.fromEntries(temperatures) : undefined,
    };
    const known = Object.entries(values).filter(([, v]) => v !== undefined);
    return known.length > 0 ? Object.fromEntries(known) : null;
}
