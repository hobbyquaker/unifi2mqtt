import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {readSystem} from '../lib/system.js';
import {NetworkState} from '../lib/model.js';
import {discoveryModel} from '../lib/hadiscovery.js';

const ap = {
    mac: '78:8a:20:00:00:01',
    name: 'AP Attic',
    state: 1,
    has_temperature: false,
    'system-stats': {cpu: '5.7', mem: '45.6', uptime: '5276060'},
};
const gateway = {
    mac: '78:8a:20:00:00:09',
    name: 'Gateway',
    state: 1,
    has_temperature: true,
    general_temperature: 48,
    temperatures: [
        {name: 'Local', type: 'board', value: 48.25},
        {name: 'CPU', type: 'cpu', value: 66.21},
    ],
    'system-stats': {cpu: '12', mem: '71.3'},
};
const values = (result) => Object.fromEntries(result.changes.map((c) => [c.item, c.value]));

describe('readSystem', () => {
    test('strings become numbers, no temperature without a sensor', () => {
        assert.deepEqual(readSystem(ap), {cpu: 5.7, mem: 45.6});
        assert.deepEqual(readSystem({...ap, general_temperature: 0}), {cpu: 5.7, mem: 45.6});
    });

    test('temperatures by the name of the sensor', () => {
        assert.deepEqual(readSystem(gateway), {
            cpu: 12,
            mem: 71.3,
            temperature: 48,
            temperatures: {Local: 48.3, CPU: 66.2},
        });
    });

    test('nothing usable is null, odd values are left out', () => {
        assert.equal(readSystem({}), null);
        assert.equal(readSystem({'system-stats': {}, temperatures: 'x'}), null);
        assert.deepEqual(
            readSystem({
                'system-stats': {cpu: 'N/A', mem: '', uptime: '1'},
                general_temperature: -4.5,
                temperatures: [null, {value: 3}, {name: 'PHY', value: null}],
            }),
            {temperature: -4.5},
        );
    });
});

describe('--system-stats', () => {
    test('nothing without the option', () => {
        assert.equal('device/Gateway/system' in values(new NetworkState().applyDevices([gateway])), false);
    });

    test('published when changed, kept while offline, cleared when the device is gone', () => {
        const state = new NetworkState({systemStats: true});
        const first = state.applyDevices([ap]);
        assert.deepEqual(values(first)['device/AP_Attic/system'], {cpu: 5.7, mem: 45.6});
        assert.equal(first.discovery, true);
        assert.deepEqual(state.applyDevices([ap]).changes, []);

        const busy = state.applyDevices([{...ap, 'system-stats': {cpu: '20.6', mem: '45.6'}}]);
        assert.deepEqual(values(busy), {'device/AP_Attic/system': {cpu: 20.6, mem: 45.6}});
        assert.equal(busy.discovery, false);

        const offline = state.applyDevices([{...ap, state: 0, 'system-stats': {}}]);
        assert.deepEqual(values(offline), {'device/AP_Attic/online': false});
        assert.equal(offline.discovery, false);

        assert.ok(state.applyDevices([]).clear.includes('device/AP_Attic/system'));
    });

    test('a renamed device moves its item', () => {
        const state = new NetworkState({systemStats: true});
        state.applyDevices([ap]);
        const renamed = state.applyDevices([{...ap, name: 'AP Loft'}]);
        assert.ok(renamed.clear.includes('device/AP_Attic/system'));
        assert.deepEqual(values(renamed)['device/AP_Loft/system'], {cpu: 5.7, mem: 45.6});
    });

    test('Home Assistant: a sensor per reading', () => {
        const announced = (options, more) => {
            const state = new NetworkState(options);
            state.applyDevices([gateway]);
            return discoveryModel({name: 'unifi', devices: state.deviceList(), ...more})[1].components;
        };
        assert.deepEqual(Object.keys(announced({})), ['online', 'led', 'clients']);
        const c = announced({systemStats: true});
        assert.deepEqual(Object.keys(c).slice(3), [
            'system_cpu',
            'system_mem',
            'system_temperature',
            'system_temperature_local',
            'system_temperature_cpu',
        ]);
        assert.equal(c.system_cpu.stat_t, 'unifi/status/device/Gateway/system');
        assert.equal(c.system_cpu.val_tpl, '{{ value_json.val.cpu | default(none) }}');
        assert.equal(c.system_temperature_cpu.val_tpl, '{{ value_json.val.temperatures["CPU"] | default(none) }}');
        assert.equal(c.system_temperature_cpu.unit_of_meas, '°C');
        assert.equal(c.system_mem.uniq_id, 'unifi2mqtt_unifi_dev_788a20000009_system_mem');
        const plain = announced({systemStats: true}, {jsonPayloads: false});
        assert.equal(plain.system_cpu.val_tpl, '{{ value_json.cpu | default(none) }}');
    });
});
