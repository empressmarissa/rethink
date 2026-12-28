import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadHassioConfig } from '@/util/hassio'
import { normalize } from '@/util/config'
import { PairedBroker, PairedLaundry } from '@/cloud/x7_local'
import type { ClipDeployMessage } from '@/cloud/thinq2/clip'
import type { Client } from '@/cloud/mqtt-broker'

test('HAOS migration accepts only both known source addresses and profiles', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'rethink-paired-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const washer = { id: JSON.stringify(['a', 'VCEWL2QEUK', '1']), offset: 39 }
    const dryer = { id: JSON.stringify(['b', 'SDH_X7_7008', '2']), offset: 26 }
    const clients = ['127.0.0.1', '127.0.0.2']
    assert.throws(() => new PairedLaundry(dir, clients))
    writeFileSync(join(dir, 'remote.json'), JSON.stringify({ washer, dryer }))
    writeFileSync(join(dir, 'power.json'), '{}')
    assert.throws(() => new PairedLaundry(dir, ['127.0.0.1', '127.0.0.1']))
    assert.throws(() => new PairedLaundry(dir, ['127.0.0.1', '0.0.0.0/0']))
    const paired = new PairedLaundry(dir, clients)
    const deploy = { kind: 'SDH_X7_7008', did: 'b', data: { appInfo: { DeviceType: '202' } } } as ClipDeployMessage
    assert.ok(paired.accepts(clients[1], deploy))
    assert.ok(!paired.accepts(clients[0], deploy))
    assert.ok(!paired.accepts(clients[1], { ...deploy, did: 'a' }))
    assert.ok(!paired.accepts(clients[1], { ...deploy, kind: 'VCEWL2QEUK' }))
    assert.deepEqual(paired.load('dryer', 'changed'), {})
    paired.save('dryer', dryer.id, dryer, { last_power: 'Off', last_report: new Date().toISOString() })
    const after = new PairedLaundry(dir, clients)
    assert.equal(after.load('dryer', dryer.id).history?.last_power, 'Off')
    assert.equal(after.load('washer', washer.id).profile?.offset, 39)
    const options = join(dir, 'options.json')
    writeFileSync(options, JSON.stringify({ mqtt_url: 'mqtt://localhost' }))
    const config = normalize(await loadHassioConfig(dir, options, true))
    assert.equal(config.https_port.advertise_url, 'https://rethink.lan:443')
    assert.equal(config.https_port.bind?.port, 8443)
    assert.equal(config.mqtts_port.advertise_url, 'ssl://rethink.lan:18884')
    assert.equal(config.mqtts_port.bind?.port, 8883)
    for (const port of [
        config.management_port,
        config.http_port,
        config.mqtt_port,
        config.thinq1_port,
        config.thinq1_https_port,
        config.thinq1_http_port,
    ])
        assert.equal(port.bind, undefined)
    assert.equal(config.bridge, undefined)
    assert.ok(!existsSync(join(dir, 'config.jsonc.example')))
})
test('paired broker never forwards appliance publications or crosses device topics', () => {
    const broker = new PairedBroker()
    const received: string[] = []
    const clients = ['washer', 'dryer'].map(
        (did) => ({ deployMsg: { did }, try_publish: () => received.push(did) }) as unknown as Client,
    )
    for (const c of clients) broker.clients.add(c)
    const packet = { topic: 'lime/devices/washer', payload: 'test', qos: 0, retain: false, dup: false } as const
    broker.publish(packet, clients[1])
    assert.deepEqual(received, [])
    broker.publish(packet, null)
    assert.deepEqual(received, ['washer'])
})
