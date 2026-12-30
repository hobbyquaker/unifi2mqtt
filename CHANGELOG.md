# Changelog

## 2.2.0

### Added

- **`--ports`**: link, name, speed and PoE values of every switch port, as `device/<key>/port/<n>/up`, `/details` and
  `/poe`, in Home Assistant the link and the PoE power. Off by default; without it nothing changes. No further request
  to the controller, new values with every `--poll-interval`
  ([#24](https://github.com/hobbyquaker/unifi2mqtt/issues/24), suggested by @RlfSt with a patch that showed the
  way).
- **`--poe-control`**: switch the PoE of a switch port on and off (`set/device/<key>/port/<n>/poe_enabled`, with the same
  item under `status`) and power-cycle it (`…/power_cycle`). An option of its own, off by default. Switching on restores
  the PoE mode the port had; the settings of the other ports are written back as they were read; the uplink port is
  refused. In Home Assistant a switch and a button per PoE port, disabled at first. Switching a port off cuts the power
  of whatever hangs on it ([#24](https://github.com/hobbyquaker/unifi2mqtt/issues/24)).
- **`--system-stats`**: CPU, memory and temperatures of every device as `device/<key>/system`, in Home Assistant a sensor
  for each. Off by default, because the values change with every poll; no further request to the controller
  ([#25](https://github.com/hobbyquaker/unifi2mqtt/issues/25), suggested by @RlfSt).

Thanks to @RlfSt, who tested the first two on a UDM Pro (Network 10.6.109) with a USW Flex, USW Enterprise 8,
USW Pro 24 PoE and USW Lite 8 — there is no UniFi switch here to test with.

## 2.1.0

### Added

- **`--traffic`**: how much each wireless client transfers, as `client/<key>/traffic` with `{down, up}` in Mbit/s, seen
  from the client. Off by default, because these items change with every poll. Computed from the controller's byte counters
  and its `last_seen`; checked on a self-hosted controller 9.1 against the counters of a router and a switch. Wired
  clients have none. The sum of the clients is what an access point carries; the controller's own counter of the access
  point was 15 % too low there and is not published.

## 2.0.7

### Security

- `ws` 8.23.0 or newer is required now (memory exhaustion through automatic pongs,
  GHSA-37g9-w4hg-h9qr). The adapter uses it for the event stream of your own UniFi controller and, when
  the broker address is a `ws://` or `wss://` one, for MQTT; exploiting it takes a malicious controller or
  broker. The Docker image gets the fixed version with this release.
- `ip-address` 10.7.8, used by the MQTT client underneath.

## 2.0.6

### Fixed

- **The WLAN switches and the devices' Online sensors stayed unknown in Home Assistant.** Their
  status is a JSON boolean, and the default state template `{{ value_json.val }}` rendered it as
  `False` / `True`, which never matched `pl_on: 'true'` / `stat_on: 'true'`. Fixed in
  `mqtt-interfaces-core` 0.17.1, which this release brings in: a boolean renders as `true` /
  `false`. Found through lgtv2mqtt [#21](https://github.com/hobbyquaker/lgtv2mqtt/issues/21),
  reported and diagnosed by @daviddu26 — thank you!
- `mqtt-interfaces-core` 0.17.1 also brings 0.17 (an availability entry of the adapter's own status
  tree waits for its item's value).

## 2.0.5

### Fixed

- **The event websocket never connected** ([#21](https://github.com/hobbyquaker/unifi2mqtt/issues/21),
  reported and diagnosed by @TnxQSO-Admin — thank you!).
  `index.js` constructed the event stream but never started it, so every connect attempt returned
  at its guard, silently, and the adapter ran on polling only (`<name>/info` said
  `events: false`). It connects now, once the poll loop has logged in; `connect()` on a stream
  that was not started says so at `debug`.
- **Stale retained presence after a restart** ([#22](https://github.com/hobbyquaker/unifi2mqtt/issues/22),
  reported by @TnxQSO-Admin with the analysis that became the fix — thank you!).
  A client that left the network while the adapter was down kept `present: true` for ever: the
  adapter never knew what it had retained. With mqtt-interfaces-core 0.16 it reads back its
  retained status on the first broker connect and, after the first poll, clears every `client/`,
  `device/` and `wifi/` item the controller no longer reports (README "Topics"). On an older core
  the readback is skipped.
- **A rate-limited login (HTTP 429) was retried every 10 s** ([#23](https://github.com/hobbyquaker/unifi2mqtt/issues/23),
  reported by @TnxQSO-Admin — thank you!),
  which on UniFi OS Server kept the account lockout alive and, at the default verbosity, went
  quiet after one warning. Now the adapter waits for `Retry-After` when sent, else 5 minutes
  doubling up to 30, and warns on every attempt (`lib/retry.js`).

Thanks to @TnxQSO-Admin for three precise reports from a self-hosted UniFi OS Server, each with the
cause already pinned down — they are also the first evidence from a real UniFi OS controller that
the login, the polling and the event websocket work as the code assumes — and to @daviddu26 for
the first report of this adapter running on a UniFi Dream Router
([#20](https://github.com/hobbyquaker/unifi2mqtt/issues/20)).

## 2.0.4

### Fixed

- **Home Assistant refused every device this adapter published.** The availability entries of the
  discovery payload carried `avty_tpl`. Inside an entry of an `availability` list
  that key expands to `availability_template`, which Home Assistant's schema for such an entry does
  not allow (there the template is `val_tpl`), and the device payload is validated as a whole: HA
  logged "Invalid MQTT device discovery payload" through
  `homeassistant.components.mqtt.discovery` and created nothing of the device. Found on lgtv2mqtt
  ([#20](https://github.com/hobbyquaker/lgtv2mqtt/issues/20)), fixed in `mqtt-interfaces-core`
  0.15.2.
  **After updating**, clear the retained discovery messages once so nothing of the refused payloads
  is left behind (`mosquitto_sub -t 'homeassistant/device/#' -v` shows them; an empty retained
  message on such a topic removes it).
- The core moves from 0.8 to 0.15.2 with this release.

## 2.0.3

- mqtt-interfaces-core 0.8: the instance publishes `<name>/maintenance/stats` (memory, CPU share, event loop lag) every 60 s — `--stats-interval`, 0 = off; she shows it on the Instances tab.

## 2.0.1

- `client/<key>/details` carries `band` (`2.4 GHz` / `5 GHz` / `6 GHz`, from the controller's `radio`) and `channel` (#1).
- `set/device/<key>/provision` force-provisions a device — the controller sometimes leaves an AP behind after a WLAN change (#5).
- An expired session that the Network application reports as HTTP 200 with `meta.msg: api.err.LoginRequired` (not only as 401/403) is renewed transparently.
- Login rejections are classified in the error message: invalid credentials (UniFi OS `403 AUTHENTICATION_FAILED_INVALID_CREDENTIALS`, legacy `api.err.Invalid`) with a hint that a local account is needed, and accounts with two-factor authentication (HTTP 499, `MFA_AUTH_REQUIRED` / `api.err.Ubic2faTokenRequired`), which cannot be used non-interactively.
- `scripts/dump.js`: logs in, fetches the api responses unifi2mqtt relies on (plus site health, networks, event history, the v2 and Integration API endpoints for evaluation), captures the event websocket for a while and writes everything redacted to a directory — the way to get fixtures from real controllers (README "Controller compatibility").
- The CSRF token is also taken from the `csrfToken` claim of the UniFi OS `TOKEN` cookie when the console sends no `x-csrf-token` header.

## 2.0.0

Complete rewrite on [mqtt-interfaces-core](https://github.com/hobbyquaker/mqtt-interfaces-core)
(mqtt-smarthome spec 2.x), like the author's other xyz2mqtt adapters. The 2018 code base
(`ubnt-unifi`, `mqtt@2`, `yargs@12`, CommonJS) is gone; the topic layout changed — see the
migration section below. **Nothing has been verified against a real controller yet** (the
implementation follows the documented UniFi OS and legacy APIs and is tested against fixtures);
see README "Controller compatibility" and the roadmap.

### Breaking

- **Topics.** Clients are no longer nested under their SSID by hostname
  (`status/wifi/<ssid>/client/<hostname>`) but live under `status/client/<key>/present` (bool)
  and `status/client/<key>/details` (object), wired clients included; `<key>` is the client's
  alias, hostname or mac (`--client-key`). Connect/disconnect events moved from
  `status/wifi/<ssid>/event/{connected,disconnected}` to one `status/event/client` topic with an
  object payload (`type`, `client`, `mac`, `ssid`, `ap`, …). `clientCount` is `client_count`
  (now all clients; `client_count/wireless` matches the old wifi-only sum) and
  `wifi/<ssid>/clientCount` is `wifi/<ssid>/client_count`. SSID and device names are sanitised
  for topics (whitespace, `/`, `+`, `#` → `_`).
- **Payloads** are `{val, ts, lc}` JSON by default (`--no-json-payloads` for plain values); the
  old `{val, mac, ts}` client payload is gone — the mac is in `details` and in the event object.
- **Options.** `--unifi-host`/`--unifi-port` are one `--controller` url (`-c`), `--unifi-user` is
  `--username`, `--unifi-password` is `--password`, `--unifi-site` is `--site`; the broker url is
  `--mqtt-url` (`-u`/`--url` still work). `--username` and `--controller` are mandatory (no
  `admin`/`127.0.0.1` defaults). Environment variables are prefixed `UNIFI2MQTT_`
  (previously unprefixed yargs `.env()`). Unknown options are rejected.
- Node ^20.19, ^22.12 or >= 24; the package is an ES module.
- `--insecure` is still off by default; UniFi consoles with their self-signed certificate need
  `-k` as before.

### Added

- UniFi OS consoles (UDM, UDR, UCK G2, Cloud Gateways) next to legacy self-hosted controllers;
  auto-detected, `--mode` overrides. Session renewal on 401, CSRF handling for both.
- Wired clients, `details` per client (mac, name, hostname, ip, wired, ssid, ap, network),
  `--presence-timeout`, `--clients` filter, `--client-key`.
- UniFi devices: `device/<key>/online`, `/clients`, `/details` next to the `led` item; device
  events (adopted, restarted, …) trigger a device refresh.
- Home Assistant MQTT discovery (device-based): a `device_tracker` per client
  (`--no-ha-clients` to skip), an HA device per access point / switch / gateway (connectivity,
  LED select, client count), client count sensors and one switch per WLAN on the bridge device.
- `<name>/info`, `<name>/maintenance/set/loglevel` and `…/restart`, `--config-schema`
  (`x-env`/`x-secret`), `--mqtt-username`/`--mqtt-password`/`--mqtt-tls-ca`, `MQTT_*` fallback
  variables, journald-aware logging, `mqttInterfaces` package field — everything
  [she](https://github.com/hobbyquaker/she)'s Services page needs.
- `--install`/`--uninstall` as systemd template service `unifi2mqtt@<name>` via the core.
- `--events`/`--no-events` (event websocket with polling fallback), `--poll-interval`,
  `--publish-raw` (`<name>/raw`: every websocket frame).
- Unit tests (`node --test`) with fixture API responses, eslint + prettier, CI and release
  workflows, Docker image on `node:22-alpine`, `deploy.sh`.

### Changed

- WLAN enable/disable uses `PUT rest/wlanconf/<id>` (was `POST upd/wlanconf/<id>`).
- The retained-client discovery at start (subscribing to the adapter's own status topics for two
  seconds to find clients that went away while it was down) is gone: presence is derived from
  the controller alone, and a client is reported absent when it disappears from the client list.

### Migration from 1.x

| 1.x                                                         | 2.0                                                                           |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `status/wifi/<ssid>/client/<hostname>` `{val, mac, ts}`     | `status/client/<key>/present` `{val, ts, lc}` + `status/client/<key>/details` |
| `status/wifi/<ssid>/event/connected` `{val: hostname, …}`   | `status/event/client` `{val: {type: "connected", client, mac, ssid, ap, …}}`  |
| `status/wifi/<ssid>/event/disconnected`                     | `status/event/client` with `type: "disconnected"`                             |
| `status/wifi/<ssid>/clientCount`                            | `status/wifi/<ssid>/client_count`                                             |
| `status/wifi/<ssid>/enabled`, `set/wifi/<ssid>/enabled`     | unchanged (SSID sanitised: `Home WiFi` → `Home_WiFi`)                         |
| `status/clientCount` (wireless)                             | `status/client_count` (all), `status/client_count/wireless`, `…/wired`        |
| `status/device/<name>/led`, `set/device/<name>/led`         | unchanged (name sanitised) + `device/<name>/online`, `/clients`, `/details`   |
| `-a/--unifi-host`, `-p/--unifi-port`                        | `-c/--controller https://host[:port]`                                         |
| `-c/--unifi-user`, `-s/--unifi-password`, `-w/--unifi-site` | `--username`, `--password`, `--site`                                          |
| `-u/--url`                                                  | `-u/--mqtt-url` (`--url` alias kept)                                          |
| env `unifi-password=…`                                      | `UNIFI2MQTT_PASSWORD=…` (see `--config-schema`)                               |
| pm2                                                         | `sudo unifi2mqtt --install --name unifi …` (systemd template unit) or Docker  |

## 1.1.0

- Last release of the 1.x line (2018): `ubnt-unifi` websocket events, wifi/device topics.
