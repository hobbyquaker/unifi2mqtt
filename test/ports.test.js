import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {checkPowerCycle, parsePortCommand, poeOverrides} from '../lib/ports.js';
import {NetworkState} from '../lib/model.js';
import {UnifiController} from '../lib/unifi.js';
import switches from './fixtures/switch.json' with {type: 'json'};

/** The fixture's switch; `ports` by number, other fields in `over`. */
function rack(ports = {}, over = {}) {
    const [sw] = structuredClone(switches);
    sw.port_table = sw.port_table.map((p) => ({...p, ...ports[p.port_idx]}));
    return {...sw, ...over};
}

describe('poeOverrides', () => {
    const before = switches[0].port_overrides;

    test('switches off one port and touches nothing else', () => {
        const raw = rack();
        const result = poeOverrides(raw, 3, false);
        assert.deepEqual(result, [before[0], {...before[1], poe_mode: 'off'}, before[2]]);
        assert.deepEqual(raw, switches[0], 'the input is not modified');
    });

    test('a port without settings gets an entry with its port profile', () => {
        assert.deepEqual(poeOverrides(rack(), 2, false), [
            ...before,
            {port_idx: 2, portconf_id: '5e1b0000000000000000c002', poe_mode: 'off'},
        ]);
    });

    test('switching on restores the mode the port had', () => {
        const off = rack({4: {poe_mode: 'off'}});
        off.port_overrides[2].poe_mode = 'off';
        assert.deepEqual(poeOverrides(off, 4, true, 'pasv24'), before);
        // unknown: what the port can do, but never passive 24 V
        assert.equal(poeOverrides(off, 4, true)[2].poe_mode, 'auto');
        off.port_table[3].poe_caps = 8;
        assert.equal(poeOverrides(off, 4, true)[2].poe_mode, 'passthrough');
        for (const caps of [4, 0, undefined, '7']) {
            off.port_table[3].poe_caps = caps;
            assert.throws(() => poeOverrides(off, 4, true), /earlier PoE mode of port 4 is unknown/);
        }
    });

    test('off and on again before the port table followed', () => {
        const raw = rack();
        raw.port_overrides = poeOverrides(raw, 4, false);
        assert.equal(raw.port_table[3].poe_mode, 'pasv24');
        assert.deepEqual(poeOverrides(raw, 4, true), before);
    });

    test('nothing to write when it already is as wanted', () => {
        assert.equal(poeOverrides(rack(), 3, true), null);
        const off = rack({3: {poe_mode: 'off'}});
        off.port_overrides[1].poe_mode = 'off';
        assert.equal(poeOverrides(off, 3, false), null);
    });

    test('refuses what is not as expected', () => {
        const refused = (raw, port, message, on = false) => assert.throws(() => poeOverrides(raw, port, on), message);
        refused(undefined, 3, /not connected/);
        refused(rack({}, {state: 0}), 3, /not connected/);
        refused(rack({}, {port_table: undefined}), 3, /reports no ports/);
        refused(rack(), 9, /no port 9/);
        refused(rack({4: {port_idx: 3}}), 3, /more than once/);
        refused(rack(), 17, /port 17 has no PoE/, true);
        refused(rack({3: {port_poe: undefined}}), 3, /has no PoE/);
        refused(rack({3: {poe_mode: 'turbo'}}), 3, /unknown PoE mode: "turbo"/);
        refused(rack({3: {poe_mode: undefined}}), 3, /unknown PoE mode/);
        for (const overrides of [undefined, null, {}, 'x']) {
            refused(rack({}, {port_overrides: overrides}), 3, /no port_overrides/);
        }
        const twice = [
            {port_idx: 3, poe_mode: 'auto'},
            {port_idx: 3, poe_mode: 'off'},
        ];
        for (const overrides of [[null], ['x'], [[]], [{port_idx: '3'}], twice]) {
            refused(rack({}, {port_overrides: overrides}), 3, /unknown form/);
        }
        refused(rack({}, {port_overrides: [{port_idx: 3, poe_mode: 1}]}), 3, /unknown PoE mode/);
    });

    test('the uplink is not switched off or power-cycled, but may be switched on', () => {
        assert.throws(() => poeOverrides(rack(), 1, false), /port 1 is the uplink/);
        assert.throws(() => poeOverrides(rack({3: {is_uplink: undefined}}), 3, false), /possibly the uplink/);
        assert.equal(poeOverrides(rack({1: {poe_mode: 'off'}}), 1, true).at(-1).poe_mode, 'auto');
        assert.throws(() => checkPowerCycle(rack({1: {poe_enable: true}}), 1), /uplink/);
    });

    test('power cycle needs a port that supplies power', () => {
        assert.doesNotThrow(() => checkPowerCycle(rack(), 3));
        assert.throws(() => checkPowerCycle(rack(), 2), /supplies no power/);
        assert.throws(() => checkPowerCycle(rack({3: {poe_mode: 'off'}}), 3), /supplies no power/);
        const justOff = rack();
        justOff.port_overrides = poeOverrides(justOff, 3, false);
        assert.throws(() => checkPowerCycle(justOff, 3), /supplies no power/);
        assert.throws(() => checkPowerCycle(rack(), 17), /no PoE/);
        assert.throws(() => checkPowerCycle(rack({}, {state: 0}), 3), /not connected/);
    });
});

describe('parsePortCommand', () => {
    const topic = (s) => s.split('/');

    test('topics and payloads', () => {
        const parts = topic('device/Rack/port/3/poe_enabled');
        assert.deepEqual(parsePortCommand(parts, 'off'), {key: 'Rack', port: 3, action: 'poe_enabled', on: false});
        assert.equal(parsePortCommand(parts, true).on, true);
        assert.equal(parsePortCommand(topic('device/Rack/port/3/power_cycle'), true).action, 'power_cycle');
        for (const other of ['device/Rack/led', 'device/Rack/port/3/up', 'wifi/x/port/3/poe_enabled']) {
            assert.equal(parsePortCommand(topic(other), true), null);
        }
    });

    test('invalid ones are refused', () => {
        const parts = topic('device/Rack/port/3/poe_enabled');
        for (const value of [undefined, null, '', 'auto', {}, [], [true]]) {
            assert.throws(() => parsePortCommand(parts, value), /not a boolean/);
        }
        for (const n of ['0', 'x', '-1', '1.5', '03', '1000']) {
            assert.throws(() => parsePortCommand(topic(`device/Rack/port/${n}/poe_enabled`), true), /port number/);
        }
        assert.throws(() => parsePortCommand(topic('device/Rack/port/3/power_cycle'), false), /takes true only/);
    });
});

describe('port commands on the controller', () => {
    const id = switches[0]._id;

    /** A controller that keeps the overrides it is sent; `slow` answers later. */
    function setup(device = rack()) {
        const calls = [];
        const request = async ({method, url, body}) => {
            const path = new URL(url).pathname.replace('/api/s/default/', '');
            const reply = (data) => ({status: 200, headers: {}, body: JSON.stringify({meta: {rc: 'ok'}, data})});
            if (path === '/api/login') {
                return {...reply([]), headers: {'set-cookie': ['unifises=x']}};
            }
            await new Promise((resolve) => setTimeout(resolve, 2));
            calls.push({method, path, body});
            if (method === 'PUT') {
                Object.assign(device, structuredClone(body));
            }
            return reply(path === 'stat/device' ? [device] : []);
        };
        const controller = new UnifiController({
            url: 'https://c',
            username: 'u',
            password: 'p',
            mode: 'legacy',
            request,
        });
        return {controller, calls, device};
    }

    test('reads the device right before writing and sends only port_overrides', async () => {
        const {controller, calls} = setup();
        assert.equal(await controller.setPortPoe(id, 3, false), true);
        assert.deepEqual(
            calls.map((c) => `${c.method} ${c.path}`),
            ['GET stat/device', `PUT rest/device/${id}`],
        );
        assert.deepEqual(Object.keys(calls[1].body), ['port_overrides']);
    });

    test('parallel commands do not undo each other', async () => {
        const {controller, calls, device} = setup();
        await Promise.all([
            controller.setPortPoe(id, 3, false),
            controller.setPortPoe(id, 9, false).catch(() => {}), // no such port: does not hold up the others
            controller.setPortPoe(id, 4, false),
            controller.setPortPoe(id, 2, false),
        ]);
        const before = switches[0].port_overrides;
        assert.deepEqual(device.port_overrides, [
            before[0],
            {...before[1], poe_mode: 'off'},
            {...before[2], poe_mode: 'off'},
            {port_idx: 2, portconf_id: '5e1b0000000000000000c002', poe_mode: 'off'},
        ]);
        assert.deepEqual(
            calls.map((c) => c.method),
            ['GET', 'PUT', 'GET', 'GET', 'PUT', 'GET', 'PUT'],
        );
    });

    test('power cycle', async () => {
        const {controller, calls} = setup();
        await controller.powerCyclePort(id, 3);
        assert.deepEqual(calls.at(-1), {
            method: 'POST',
            path: 'cmd/devmgr',
            body: {cmd: 'power-cycle', mac: '78:8a:20:00:00:03', port_idx: 3},
        });
    });

    test('a refused command and an unknown device write nothing', async () => {
        const {controller, calls} = setup();
        await assert.rejects(() => controller.setPortPoe(id, 17, false), /no PoE/);
        await assert.rejects(() => controller.setPortPoe(id, 1, false), /uplink/);
        await assert.rejects(() => controller.powerCyclePort(id, 2), /no power/);
        await assert.rejects(() => controller.setPortPoe('other', 3, false), /no longer lists/);
        await assert.rejects(() => controller.setPortPoe(undefined, 3, false), /no longer lists/);
        assert.equal(await controller.setPortPoe(id, 3, true), false);
        assert.ok(calls.every((c) => c.method === 'GET'));
    });
});

describe('the PoE switch in the model', () => {
    const item = (n) => `device/Switch_Rack/port/${n}/poe_enabled`;
    const values = (result) => Object.fromEntries(result.changes.map(({item: i, ...rest}) => [i, rest]));

    test('one item per PoE port, and only that', () => {
        const state = new NetworkState({poeControl: true});
        const v = values(state.applyDevices([rack({4: {poe_mode: 'off'}})]));
        assert.deepEqual(
            Object.keys(v).filter((i) => i.includes('/port/')),
            [1, 2, 3, 4].map(item),
        );
        assert.deepEqual(v[item(3)], {value: true});
        assert.deepEqual(v[item(4)], {value: false});
        assert.equal(values(new NetworkState({ports: true}).applyDevices([rack()]))[item(3)], undefined);
    });

    test('the earlier mode goes along with an off, and survives a restart', () => {
        const state = new NetworkState({poeControl: true});
        state.applyDevices([rack()]);
        const off = [rack({4: {poe_mode: 'off'}})];
        const change = values(state.applyDevices(off))[item(4)];
        assert.deepEqual(change, {value: false, extra: {unifi: {poe_mode: 'pasv24'}}});
        assert.equal(state.portTarget('Switch_Rack', 4).earlierMode, 'pasv24');

        const next = new NetworkState({poeControl: true});
        next.restorePoeModes(
            new Map([
                [item(4), JSON.stringify({val: false, ts: 1, lc: 1, ...change.extra})],
                [item(3), 'false'],
                [item(2), '{"val":false,"unifi":{"poe_mode":"off"}}'],
                ['device/x/online', '{'],
            ]),
        );
        assert.deepEqual(values(next.applyDevices(off))[item(4)], change);
        assert.equal(next.portTarget('Switch_Rack', 4).earlierMode, 'pasv24');
        assert.equal(next.portTarget('Switch_Rack', 2).earlierMode, 'auto');
    });

    test('unknown and ambiguous names are refused', () => {
        const state = new NetworkState({poeControl: true});
        state.applyDevices([rack(), rack({}, {mac: '78:8a:20:00:00:04'})]);
        assert.throws(() => state.portTarget('nope', 1), /unknown device/);
        assert.throws(() => state.portTarget('Switch_Rack', 1), /more than one device/);
    });
});
