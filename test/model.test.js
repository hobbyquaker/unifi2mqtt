import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {NetworkState, trafficRate, topicKey, normalizeMac, splitList} from '../lib/model.js';
import {readPorts} from '../lib/ports.js';
import {normalizeEvent} from '../lib/events.js';
import sta from './fixtures/sta.json' with {type: 'json'};
import devices from './fixtures/device.json' with {type: 'json'};
import switches from './fixtures/switch.json' with {type: 'json'};
import wlans from './fixtures/wlanconf.json' with {type: 'json'};
import events from './fixtures/events.json' with {type: 'json'};

const evt = (name) => normalizeEvent(events[name].data[0]);

function clock(start = 1756200000000) {
    let t = start;
    const now = () => t;
    now.advance = (ms) => {
        t += ms;
    };
    return now;
}

function items(result) {
    return Object.fromEntries(result.changes.map((c) => [c.item, c.value]));
}

/** A state that has seen the fixtures once. */
function seeded(options = {}) {
    const now = clock();
    const state = new NetworkState({now, ...options});
    state.applyDevices(devices);
    state.applyWlans(wlans);
    const first = state.applyClients(sta);
    return {state, now, first};
}

describe('helpers', () => {
    test('topicKey strips separators and wildcards', () => {
        assert.equal(topicKey('Home WiFi'), 'Home_WiFi');
        assert.equal(topicKey(' a/b+c#d '), 'a_b_c_d');
        assert.equal(topicKey('Bastis-iPhone'), 'Bastis-iPhone');
        assert.equal(topicKey('Küche AP'), 'Küche_AP');
        assert.equal(topicKey(''), '');
    });

    test('normalizeMac', () => {
        assert.equal(normalizeMac('AA:BB:CC:DD:EE:01'), 'aa:bb:cc:dd:ee:01');
        assert.equal(normalizeMac('aabbccddee01'), 'aa:bb:cc:dd:ee:01');
        assert.equal(normalizeMac('AA-BB-CC-DD-EE-01'), 'aa:bb:cc:dd:ee:01');
        assert.equal(normalizeMac('weird'), 'weird');
    });

    test('splitList', () => {
        assert.deepEqual(splitList(['a,b', 'c']), ['a', 'b', 'c']);
        assert.deepEqual(splitList('a b,,c'), ['a', 'b', 'c']);
        assert.deepEqual(splitList([]), []);
        assert.deepEqual(splitList(undefined), []);
    });
});

describe('clients from stat/sta', () => {
    test('items for every client, keyed by alias → hostname → mac', () => {
        const {first} = seeded();
        const v = items(first);
        assert.equal(v['client/Basti_iPhone/present'], true);
        assert.deepEqual(v['client/Basti_iPhone/details'], {
            mac: 'aa:bb:cc:dd:ee:01',
            name: 'Basti iPhone',
            hostname: 'bastis-iphone',
            ip: '192.168.1.101',
            wired: false,
            ssid: 'Home WiFi',
            band: '5 GHz',
            channel: 36,
            ap: 'AP Living Room',
            network: 'LAN',
        });
        assert.equal(v['client/printer/present'], true);
        assert.deepEqual(v['client/printer/details'].wired, true);
        assert.equal(v['client/printer/details'].ssid, null);
        assert.equal(v['client/printer/details'].band, null);
        assert.equal(v['client/Basti_iPhone/details'].band, '5 GHz');
        assert.equal(v['client/Basti_iPhone/details'].channel, 36);
        assert.equal(v['client/printer/details'].ap, 'Switch Office');
        assert.equal(v['client/guest-laptop/present'], true);
        assert.equal(first.clear.length, 0);
        assert.equal(first.discovery, true);
    });

    test('counts: total, wireless, wired, per ssid (wlans without clients report 0)', () => {
        const {first} = seeded();
        const v = items(first);
        assert.equal(v.client_count, 3);
        assert.equal(v['client_count/wireless'], 2);
        assert.equal(v['client_count/wired'], 1);
        assert.equal(v['wifi/Home_WiFi/client_count'], 1);
        assert.equal(v['wifi/Guests/client_count'], 1);
    });

    test('a second identical poll reports nothing', () => {
        const {state} = seeded();
        const again = state.applyClients(sta);
        assert.deepEqual(again.changes, []);
        assert.equal(again.discovery, false);
    });

    test('a client missing from the poll is absent at once with timeout 0', () => {
        const {state, now} = seeded();
        now.advance(60000);
        const v = items(state.applyClients(sta.slice(1)));
        assert.equal(v['client/Basti_iPhone/present'], false);
        assert.equal(v.client_count, 2);
        assert.equal(v['wifi/Home_WiFi/client_count'], 0);
        assert.equal(v['client/printer/present'], undefined, 'unchanged items are not repeated');
    });

    test('presence timeout keeps a client present until it elapses', () => {
        const {state, now} = seeded({presenceTimeout: 300});
        now.advance(60000);
        let v = items(state.applyClients(sta.slice(1)));
        assert.equal(v['client/Basti_iPhone/present'], undefined);
        assert.equal(v.client_count, undefined);
        now.advance(240000);
        v = items(state.applyClients(sta.slice(1)));
        assert.equal(v['client/Basti_iPhone/present'], false);
        assert.equal(v.client_count, 2);
    });

    test('client-key hostname and mac', () => {
        const byHost = new NetworkState({clientKey: 'hostname'});
        assert.ok('client/bastis-iphone/present' in items(byHost.applyClients(sta)));
        const byMac = new NetworkState({clientKey: 'mac'});
        assert.ok('client/aa:bb:cc:dd:ee:01/present' in items(byMac.applyClients(sta)));
    });

    test('duplicate names get a mac suffix; a client without any name falls back to its mac', () => {
        const state = new NetworkState();
        const v = items(
            state.applyClients([
                {mac: 'aa:bb:cc:dd:ee:01', hostname: 'phone'},
                {mac: 'aa:bb:cc:dd:ee:02', hostname: 'phone'},
                {mac: 'aa:bb:cc:dd:ee:03'},
            ]),
        );
        assert.ok('client/phone/present' in v);
        assert.ok('client/phone_ee02/present' in v);
        assert.ok('client/aa:bb:cc:dd:ee:03/present' in v);
    });

    test('a renamed client moves to a new key and clears the old topics', () => {
        const {state} = seeded();
        const renamed = sta.map((c) => (c.hostname === 'printer' ? {...c, name: 'Office Printer'} : c));
        const result = state.applyClients(renamed);
        assert.deepEqual(result.clear, ['client/printer/present', 'client/printer/details']);
        assert.equal(items(result)['client/Office_Printer/present'], true);
        assert.equal(result.discovery, true);
    });

    test('--clients filter limits per-client topics, not the counts', () => {
        const {first, state} = seeded({clients: ['AA:BB:CC:DD:EE:01', 'printer']});
        const v = items(first);
        assert.ok('client/Basti_iPhone/present' in v);
        assert.ok('client/printer/present' in v);
        assert.ok(!('client/guest-laptop/present' in v));
        assert.equal(v.client_count, 3);
        assert.deepEqual(
            state.clientList().map((c) => c.key),
            ['Basti_iPhone', 'printer'],
        );
    });
});

describe('websocket events', () => {
    test('connect event: new client present immediately, event item not retained', () => {
        const {state, now} = seeded();
        now.advance(60000); // the fixture event happened 60 s after the seed
        const result = state.applyEvent(evt('connected'));
        const v = items(result);
        assert.equal(v['client/new-phone/present'], true);
        assert.equal(v['client/new-phone/details'].ssid, 'Home WiFi');
        assert.equal(v['client/new-phone/details'].ap, 'AP Living Room');
        assert.equal(v.client_count, 4);
        assert.equal(v['wifi/Home_WiFi/client_count'], 2);
        const event = result.changes.find((c) => c.item === 'event/client');
        assert.equal(event.retain, false);
        assert.deepEqual(event.value, {
            type: 'connected',
            client: 'new-phone',
            mac: 'aa:bb:cc:dd:ee:04',
            hostname: 'new-phone',
            ssid: 'Home WiFi',
            ap: 'AP Living Room',
            wired: false,
            guest: false,
            time: 1756200060000,
            msg: events.connected.data[0].msg,
        });
        assert.equal(result.discovery, true);
    });

    test('a client first seen through an event survives the next poll for a grace period', () => {
        const {state, now} = seeded();
        state.applyEvent(evt('connected'));
        now.advance(5000);
        let v = items(state.applyClients(sta));
        assert.equal(v['client/new-phone/present'], undefined, 'still present');
        now.advance(60000);
        v = items(state.applyClients(sta));
        assert.equal(v['client/new-phone/present'], false);
    });

    test('disconnect event with timeout 0: absent at once', () => {
        const {state} = seeded();
        const v = items(state.applyEvent(evt('disconnected')));
        assert.equal(v['client/Basti_iPhone/present'], false);
        assert.equal(v.client_count, 2);
        assert.equal(v['wifi/Home_WiFi/client_count'], 0);
        assert.equal(state.nextExpiry(), null);
    });

    test('disconnect event with timeout: expire() flips it later, a reconnect cancels', () => {
        const {state, now} = seeded({presenceTimeout: 120});
        now.advance(120000); // event time is 120 s after the seed
        let result = state.applyEvent(evt('disconnected'));
        assert.equal(items(result)['client/Basti_iPhone/present'], undefined);
        assert.equal(items(result)['event/client'].type, 'disconnected');
        assert.equal(state.nextExpiry(), 120000);
        now.advance(60000);
        assert.deepEqual(state.expire().changes, []);
        assert.equal(state.nextExpiry(), 60000);
        // comes back → expiry cancelled
        state.applyEvent({...evt('connected'), mac: 'aa:bb:cc:dd:ee:01', hostname: 'bastis-iphone'});
        assert.equal(state.nextExpiry(), null);
        now.advance(120000);
        assert.deepEqual(state.expire().changes, []);
        // and leaves again, for good
        state.applyEvent({...evt('disconnected'), time: now()});
        now.advance(120000);
        result = state.expire();
        assert.equal(items(result)['client/Basti_iPhone/present'], false);
        assert.equal(items(result).client_count, 2);
    });

    test('roam keeps the client present and updates the ap', () => {
        const {state} = seeded();
        const v = items(state.applyEvent(evt('roam')));
        assert.equal(v['client/Basti_iPhone/present'], undefined);
        assert.equal(v['client/Basti_iPhone/details'].ap, '78:8a:20:00:00:03', 'unknown ap → mac');
        assert.equal(v['event/client'].type, 'roam');
    });

    test('wired guest event, device events and events for filtered clients', () => {
        const {state} = seeded({clients: ['printer']});
        const lg = items(state.applyEvent(evt('lan_guest')));
        assert.ok(!('client/visitor-pc/present' in lg), 'filtered out');
        assert.ok(!('event/client' in lg));
        assert.equal(lg.client_count, 4, 'but counted');
        assert.equal(lg['client_count/wired'], 2);
        assert.deepEqual(state.applyEvent(evt('device')).changes, []);
        assert.deepEqual(state.applyEvent(null).changes, []);
    });
});

describe('devices from stat/device', () => {
    test('items and details', () => {
        const state = new NetworkState();
        const result = state.applyDevices(devices);
        const v = items(result);
        assert.equal(v['device/AP_Living_Room/online'], true);
        assert.equal(v['device/AP_Living_Room/led'], 'default');
        assert.equal(v['device/AP_Living_Room/clients'], 2);
        assert.deepEqual(v['device/AP_Living_Room/details'], {
            mac: '78:8a:20:00:00:01',
            name: 'AP Living Room',
            model: 'U6LR',
            type: 'uap',
            ip: '192.168.1.10',
            version: '6.6.77.15402',
        });
        assert.equal(v['device/Switch_Office/online'], false);
        assert.equal(v['device/Switch_Office/led'], 'off');
        assert.equal(result.discovery, true);
        assert.equal(state.deviceByKey('Switch_Office').id, '5f1a0000000000000000d002');
        assert.equal(state.deviceByKey('nope'), undefined);
    });

    test('changes only, removed devices are cleared', () => {
        const state = new NetworkState();
        state.applyDevices(devices);
        const v = items(state.applyDevices([{...devices[0], led_override: 'on', num_sta: 3}]));
        assert.deepEqual(v, {'device/AP_Living_Room/led': 'on', 'device/AP_Living_Room/clients': 3});
        const result = state.applyDevices([{...devices[0], led_override: 'on', num_sta: 3}]);
        assert.deepEqual(result.changes, []);
        assert.deepEqual(result.clear, []);
        const removed = state.applyDevices([devices[0]]);
        assert.deepEqual(removed.clear, []);
        // the switch was already removed by the previous call
        const state2 = new NetworkState();
        state2.applyDevices(devices);
        const gone = state2.applyDevices([devices[0]]);
        assert.deepEqual(gone.clear, [
            'device/Switch_Office/online',
            'device/Switch_Office/led',
            'device/Switch_Office/clients',
            'device/Switch_Office/details',
        ]);
        assert.equal(gone.discovery, true);
    });
});

describe('wlans from rest/wlanconf', () => {
    test('enabled per ssid, lookup by key', () => {
        const state = new NetworkState();
        const v = items(state.applyWlans(wlans));
        assert.equal(v['wifi/Home_WiFi/enabled'], true);
        assert.equal(v['wifi/Guests/enabled'], false);
        assert.equal(v['wifi/Home_WiFi/client_count'], 0);
        assert.equal(state.wlanByKey('Guests').id, '5f1a0000000000000000w002');
        assert.equal(state.wlanByKey('Guests').guest, true);
        assert.deepEqual(
            state.wlanList().map((w) => w.key),
            ['Home_WiFi', 'Guests'],
        );
    });

    test('a removed wlan is cleared', () => {
        const state = new NetworkState();
        state.applyWlans(wlans);
        const result = state.applyWlans([wlans[0]]);
        assert.deepEqual(result.clear, ['wifi/Guests/enabled', 'wifi/Guests/client_count']);
        assert.equal(result.discovery, true);
    });
});

describe('presence edge cases', () => {
    test('a roam after a pending disconnect cancels the expiry', () => {
        const now = clock();
        const state = new NetworkState({now, presenceTimeout: 60});
        state.applyClients(sta);
        now.advance(120000);
        state.applyEvent(evt('disconnected'));
        assert.equal(state.nextExpiry(), 60000);
        state.applyEvent(evt('roam'));
        assert.equal(state.nextExpiry(), null);
        now.advance(120000);
        assert.deepEqual(state.expire().changes, []);
        assert.equal(state.clients.get('aa:bb:cc:dd:ee:01').present, true);
    });

    test('a poll sighting cancels a pending disconnect', () => {
        const now = clock();
        const state = new NetworkState({now, presenceTimeout: 60});
        state.applyClients(sta);
        now.advance(120000);
        state.applyEvent(evt('disconnected'));
        state.applyClients(sta);
        assert.equal(state.nextExpiry(), null);
    });

    test('a disconnect event for an unknown client creates it absent, without a pending expiry', () => {
        const state = new NetworkState({presenceTimeout: 60});
        const v = items(state.applyEvent({...evt('disconnected'), mac: 'aa:bb:cc:dd:ee:99', hostname: 'stranger'}));
        assert.equal(v['client/stranger/present'], false);
        assert.equal(state.nextExpiry(), null);
    });
});

describe('traffic', () => {
    const cam = (over) => ({mac: '02:00:00:00:00:01', hostname: 'cam', is_wired: false, ...over});

    test('rates come from the counters and the time the controller got them', () => {
        const state = new NetworkState({now: clock(), traffic: true});
        const first = items(state.applyClients([cam({tx_bytes: 0, rx_bytes: 1000, last_seen: 100})]));
        assert.equal('client/cam/traffic' in first, false);
        const next = {tx_bytes: 25000, rx_bytes: 2501000, last_seen: 120};
        assert.deepEqual(items(state.applyClients([cam(next)])), {'client/cam/traffic': {down: 0.01, up: 1}});
        // no new numbers: the rate stays
        assert.deepEqual(items(state.applyClients([cam(next)])), {});
        // counters that started again say nothing
        assert.equal(trafficRate({tx: 9, rx: 9, at: 1}, {tx_bytes: 1, rx_bytes: 1, last_seen: 2}).rate, null);
        assert.deepEqual(items(state.applyClients([]))['client/cam/traffic'], {down: 0, up: 0});
    });

    test('wired clients have none', () => {
        const state = new NetworkState({now: clock(), traffic: true});
        const wired = cam({is_wired: true, tx_bytes: 0, rx_bytes: 0, last_seen: 100});
        state.applyClients([wired]);
        assert.deepEqual(items(state.applyClients([{...wired, tx_bytes: 9e6, last_seen: 110}])), {});
    });

    test('off by default', () => {
        const state = new NetworkState({now: clock()});
        state.applyClients([cam({tx_bytes: 0, rx_bytes: 0, last_seen: 100})]);
        assert.deepEqual(items(state.applyClients([cam({tx_bytes: 9e6, rx_bytes: 9e6, last_seen: 110})])), {});
    });
});

/** The fixture's switch with other fields, and ports by number: `rack({}, {3: {up: false}, 4: null})`. */
function rack(over = {}, ports = {}) {
    const [sw] = structuredClone(switches);
    sw.port_table = sw.port_table.filter((p) => ports[p.port_idx] !== null).map((p) => ({...p, ...ports[p.port_idx]}));
    return [{...sw, ...over}];
}

describe('ports', () => {
    const base = 'device/Switch_Rack';

    test('without the option a switch is what it was in 2.1.0', () => {
        const state = new NetworkState({now: clock()});
        const first = state.applyDevices(switches);
        assert.deepEqual(first, {
            changes: [
                {item: `${base}/online`, value: true},
                {item: `${base}/led`, value: 'default'},
                {item: `${base}/clients`, value: 3},
                {
                    item: `${base}/details`,
                    value: {
                        mac: '78:8a:20:00:00:03',
                        name: 'Switch Rack',
                        model: 'US16P150',
                        type: 'usw',
                        ip: '192.168.1.12',
                        version: '7.1.26.15869',
                    },
                },
            ],
            clear: [],
            discovery: true,
        });
        assert.deepEqual(state.deviceList(), [
            {
                mac: '78:8a:20:00:00:03',
                id: '5f1a0000000000000000d003',
                key: 'Switch_Rack',
                name: 'Switch Rack',
                model: 'US16P150',
                type: 'usw',
                ip: '192.168.1.12',
                version: '7.1.26.15869',
                online: true,
                led: 'default',
                clients: 3,
            },
        ]);
        const changed = rack({}, {1: null, 3: {up: false, poe_mode: 'off', name: 'x'}});
        assert.deepEqual(state.applyDevices(changed), {changes: [], clear: [], discovery: false});
        assert.deepEqual(state.applyDevices([]).clear, [
            `${base}/online`,
            `${base}/led`,
            `${base}/clients`,
            `${base}/details`,
        ]);
    });

    test('link, details and poe of every port', () => {
        const state = new NetworkState({now: clock(), ports: true});
        const v = items(state.applyDevices(switches));
        assert.equal(v[`${base}/port/3/up`], true);
        assert.deepEqual(v[`${base}/port/3/details`], {
            name: 'AP Attic',
            enabled: true,
            speed: 1000,
            full_duplex: true,
            uplink: false,
        });
        assert.deepEqual(v[`${base}/port/3/poe`], {
            mode: 'auto',
            active: true,
            good: true,
            class: 'Class 3',
            power: 3.24,
            voltage: 53.78,
            current: 60.18,
        });
        assert.equal(v[`${base}/port/2/details`].name, 'Port 2');
        assert.equal(v[`${base}/port/17/up`], false);
        assert.equal(`${base}/port/17/poe` in v, false);
        assert.equal(Object.keys(v).filter((i) => i.includes('/port/')).length, 14);
    });

    test('only what changed is published', () => {
        const state = new NetworkState({now: clock(), ports: true});
        state.applyDevices(switches);
        assert.deepEqual(state.applyDevices(switches), {changes: [], clear: [], discovery: false});
        const result = state.applyDevices(rack({}, {3: {poe_power: '3.30'}}));
        assert.deepEqual(Object.keys(items(result)), [`${base}/port/3/poe`]);
        assert.equal(result.discovery, false);
        assert.equal(state.applyDevices(rack({}, {3: {name: 'AP Roof'}})).discovery, true);
    });

    test('missing and oddly typed fields are left out', () => {
        const [port] = readPorts({
            port_table: [
                {
                    port_idx: 1,
                    name: 7,
                    up: 'true',
                    enable: 1,
                    speed: '1000 Mbps',
                    full_duplex: null,
                    port_poe: true,
                    poe_mode: 3,
                    poe_enable: 'yes',
                    poe_power: '',
                    poe_voltage: 'n/a',
                    poe_current: NaN,
                },
            ],
        });
        assert.deepEqual(port.items, {details: {name: 'Port 1'}, poe: {}});
        assert.equal(port.mode, null);
        // a port without a link has no speed
        assert.equal(readPorts({port_table: [{port_idx: 1, up: false, speed: 1000}]})[0].items.details.speed, 0);
        // PoE only where the controller says so
        assert.equal(
            'poe' in readPorts({port_table: [{port_idx: 1, port_poe: 'x', poe_mode: 'auto'}]})[0].items,
            false,
        );
    });

    test('no usable port table, no ports', () => {
        const junk = [null, 1, 'x', [], {name: 'wan', up: true}, {port_idx: '1'}, {port_idx: 0}, {port_idx: 1.5}];
        for (const table of [undefined, null, {}, 'x', [], junk]) {
            assert.deepEqual(readPorts({port_table: table}), []);
        }
        assert.deepEqual(readPorts(undefined), []);
        const twice = [
            {port_idx: 1, up: true},
            {port_idx: 1, up: false},
        ];
        assert.equal(readPorts({port_table: twice}).length, 1);
        const state = new NetworkState({now: clock(), ports: true});
        assert.equal(Object.keys(items(state.applyDevices(devices))).length, 8);
    });

    test('an offline switch without a port table keeps its last ports', () => {
        const state = new NetworkState({now: clock(), ports: true});
        state.applyDevices(switches);
        const result = state.applyDevices(rack({state: 0, port_table: undefined}));
        assert.deepEqual(items(result), {[`${base}/online`]: false});
        assert.deepEqual(result.clear, []);
        assert.equal(result.discovery, false);
    });

    test('ports that are gone, a renamed and a removed switch are cleared', () => {
        const state = new NetworkState({now: clock(), ports: true});
        state.applyDevices(switches);
        const gone = state.applyDevices(rack({}, {17: null}));
        assert.deepEqual(gone.clear, [`${base}/port/17/up`, `${base}/port/17/details`]);
        assert.equal(gone.discovery, true);
        const renamed = state.applyDevices(rack({name: 'Switch Cellar'}, {17: null}));
        assert.ok(renamed.clear.includes(`${base}/port/3/poe`));
        assert.equal(renamed.clear.length, 4 + 12);
        assert.equal(items(renamed)['device/Switch_Cellar/port/3/up'], true);
        assert.equal(state.applyDevices([]).clear.length, 4 + 12);
    });
});
