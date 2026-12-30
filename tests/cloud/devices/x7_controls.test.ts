import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Connection } from '@/cloud/homeassistant'
import AABBDevice from '@/cloud/devices/aabb_device'
import { operation, apply, controls } from '@/cloud/devices/x7_settings'
import { transition } from '@/cloud/devices/x7_controls'
import { MODEL as washer } from '@/cloud/devices/VCEWL2QEUK'
import { MODEL as dryer } from '@/cloud/devices/SDH_X7_7008'
import { setup, frame, record } from '@/tests/helpers/x7'
import type { Machine } from '@/cloud/devices/x7_common'

// Exercise the normal HA discovery command topics through the bridge.
function appliance(key: Machine, id?: string, extended = false) {
    const env = { ...process.env }
    process.env.RETHINK_X7_CONTROLS = '1'
    process.env.RETHINK_X7_EXTENDED = extended ? '1' : '0'
    const fixture = setup(key, id)
    for (const k of ['RETHINK_X7_CONTROLS', 'RETHINK_X7_EXTENDED']) {
        if (env[k] === undefined) delete process.env[k]
        else process.env[k] = env[k]
    }
    const { ha, dev, info, state, status } = fixture
    const press = (name: string, value = 'PRESS') => ha.setProperty(dev.id, name, 'command', value)
    const calibrate = () => {
        for (const remote of [false, true, false]) {
            status(1, undefined, 0, remote)
            press('verify')
        }
        assert.equal(state.verification, 'Verified')
        status(1, undefined, 0, true)
    }
    const last = () => AABBDevice.unframe(dev.outbox[dev.outbox.length - 1])?.toString('hex')
    return { ...fixture, press, calibrate, last }
}
test('Remote Start needs new reports, a stable course and a single signal', () => {
    const { dev, status, press, state, drop } = appliance('washer')
    status(1)
    press('verify')
    press('verify')
    assert.match(String(state.verification), /^2/)
    const ambiguous = record('washer', 1, 46, 10, true)
    ambiguous[39] = 16
    dev.inject(frame('washer', ambiguous))
    press('verify')
    status(1)
    press('verify')
    assert.equal(state.remote_start, 'None')
    assert.equal(state.ready_start, 'offline')
    status(1, 94)
    assert.match(String(state.verification), /^1/)
    assert.equal(dev.outbox.length, 1)
    drop()
})
test('apply Quick 14 separately, refuse Drum clean and reject conflicting options', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, status, press, state, last, drop } = appliance('washer', undefined, true)
    calibrate()
    press('target_course', 'Quick 14')
    press('target_temp', '95 °C')
    press('apply_settings')
    press('start')
    assert.equal(dev.outbox.length, 1)
    press('target_course', 'Quick 14')
    press('target_temp', 'Automatic')
    press('apply_settings')
    assert.equal(last(), 'f0e5000201ff020a4b7f0000')
    status(1, 75, 14, true)
    assert.match(String(state.result), /Check each option/)
    t.mock.timers.tick(4000)
    status(1, 85, 72, true)
    press('start')
    assert.equal(state.ready_start, 'offline')
    assert.equal(dev.outbox.length, 2)
    status(0, 85, 70)
    assert.equal(state.last_power, 'Off')
    drop()
})
test('AI Dry, pause, resume, cooling and end', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, status, press, state, last, drop } = appliance('dryer')
    status(1)
    press('start')
    assert.equal(dev.outbox.length, 1)
    calibrate()
    press('start', 'WRONG')
    assert.equal(dev.outbox.length, 1)
    press('start')
    press('start')
    assert.equal(dev.outbox.length, 2)
    assert.equal(last(), 'f0e5000201ff020a1c0301')
    status(14, 28, 90, true)
    assert.match(String(state.result), /Start confirmed/)
    status(2, 28, 85, true)
    t.mock.timers.tick(4000)
    press('power_off')
    assert.equal(dev.outbox.length, 2)
    press('pause')
    assert.equal(last(), 'f0e5000201ff010302')
    status(3, 28, 85, true)
    t.mock.timers.tick(4000)
    press('resume')
    assert.equal(last(), 'f0e5000201ff010303')
    status(2, 28, 84, true)
    assert.match(String(state.result), /Resume confirmed/)
    assert.equal(dev.outbox.length, 4)
    status(17, 28, 15, true)
    status(17, 28, 14, true)
    status(17, 28, 2, true)
    assert.equal(state.remaining_time, 2)
    assert.equal(state.last_alert, 'None')
    status(8, 28, 1, true)
    assert.equal(state.status, 'Cooling')
    status(4, 28, 1)
    assert.equal(state.last_alert, 'End reported')
    assert.equal(state.remaining_time, 'None')
    assert.equal(state.remote_start, 'OFF')
    const at = state.alert_time
    t.mock.timers.tick(1000)
    status(4, 28, 1)
    assert.equal(state.alert_time, at)
    drop()
})
test('malformed, stale and disarmed reports do not allow start', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, status, press, state, drop } = appliance('washer')
    calibrate()
    dev.inject(frame('washer', Buffer.alloc(64)))
    press('start')
    status(1, 46, 72, false)
    press('start')
    assert.equal(dev.outbox.length, 1)
    status(1, 46, 72, true)
    t.mock.timers.tick(46000)
    assert.equal(state.ready_start, 'offline')
    const count = dev.outbox.length
    press('start')
    assert.equal(dev.outbox.length, count)
    t.mock.timers.tick(300000)
    assert.equal(state.connection, 'Quiet')
    assert.equal(state.power, 'None')
    assert.equal(state.last_power, 'On')
    assert.equal(state.ready_power_on, 'offline')
    drop()
})
test('reconnect after verified Off allows power-on only', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const one = appliance('washer')
    one.calibrate()
    one.status(0)
    one.drop()
    const two = appliance('washer', one.dev.id)
    assert.equal(two.state.ready_power_on, 'offline')
    t.mock.timers.tick(16000)
    assert.equal(two.state.ready_power_on, 'online')
    assert.equal(two.state.ready_wake, 'offline')
    assert.equal(two.state.ready_start, 'offline')
    two.press('power_on')
    assert.equal(two.last(), 'f0a10100')
    two.drop()
})
test('a rejected write is distinct from a status confirmation', () => {
    const { dev, press, status, state, drop } = appliance('dryer')
    status(0)
    press('power_on')
    dev.inject(AABBDevice.frame(Buffer.from('30e6000201ff0102fe', 'hex')))
    assert.match(String(state.result), /rejected/)
    drop()
})
test('no inferred completion, unexpected writes or incompatible options', () => {
    assert.equal(transition(washer, undefined, 'End'), undefined)
    assert.equal(transition(dryer, 'Drying', 'Off'), undefined)
    assert.equal(transition(washer, 'Drum clean', 'End'), undefined)
    assert.equal(transition(washer, 'Washing', 'Error'), 'Error reported')
    assert.equal(controls(washer, true).course.options.length, 24)
    assert.equal(controls(dryer, true).course.options.length, 24)
    assert.throws(() => apply(washer, 85, {}, true))
    assert.throws(() => apply(washer, 75, { temp: '95 °C' }, true))
    assert.throws(() => apply(dryer, 21, { time_dry: '30 min' }, false))
    assert.throws(() => apply(dryer, 28, { dry_level: 'Extra' }, true))
    assert.throws(() => operation(dryer, 'start', 28, 3))
    assert.throws(() => operation(washer, 'start', 46, 20))
    assert.equal(
        apply(washer, 46, { temp: 'Cold', spin: '1400 rpm', rinse: 'Rinse+' }, true).toString('hex'),
        'f0e5000201ff050a2e1f082109200f7f0000',
    )
    assert.equal(apply(dryer, 21, { time_dry: '180 min' }, true).toString('hex'), 'f0e5000201ff020a157000b4')
    assert.equal(operation(washer, 'start', 46, 19).toString('hex'), 'f0e5000201ff030a2e7f04740301')
})
test('ignore retained and duplicate MQTT deliveries on control topics', () => {
    const { ha, dev, calibrate, drop } = appliance('dryer')
    calibrate()
    Object.assign(ha, { config: { rethink_prefix: 'rethink', discovery_prefix: 'homeassistant' } })
    const receive = Connection.prototype.received.bind(ha.asConnection())
    const topic = 'rethink/' + dev.id + '/start/set'
    const payload = Buffer.from('PRESS')
    for (const flags of [{ retain: true }, { dup: true }]) {
        receive(topic, payload, { cmd: 'publish', topic, payload, qos: 0, retain: false, dup: false, ...flags })
    }
    assert.equal(dev.outbox.length, 1)
    receive(topic, payload, { cmd: 'publish', topic, payload, qos: 0, retain: false, dup: false })
    assert.equal(dev.outbox.length, 2)
    drop()
})

test('F4X7011TBB exposes only the selected programme’s choices in HA', () => {
    const { info, press, state, drop } = appliance('washer', undefined, true)
    const options = (id: string) => (info.config!.components['target_' + id] as { options?: string[] }).options!
    press('target_course', 'Quick 14')
    assert.deepEqual(options('temp'), ['Automatic', '20 °C', '30 °C', '40 °C'])
    assert.ok(!options('spin').includes('No spin'))
    assert.deepEqual(options('turbo'), ['Automatic'])
    press('target_temp', '40 °C')
    press('target_course', 'Hand/Wool')
    assert.equal(state.target_temp, 'Automatic')
    assert.deepEqual(options('spin'), ['Automatic', 'No spin', '400 rpm', '800 rpm'])
    assert.ok(options('temp').includes('Cold'))
    press('target_course', 'Down jacket')
    assert.ok(options('spin').includes('1000 rpm'))
    assert.ok(!options('spin').includes('1200 rpm'))
    press('target_course', 'Cotton')
    assert.ok(options('temp').includes('95 °C'))
    press('target_course', 'Allergy care')
    assert.deepEqual(options('temp'), ['Automatic'])
    assert.deepEqual(options('steam'), ['Automatic'])
    drop()
})
test('RHX7010TBB does not offer a dry level on AI Dry or Extra on Easy Care', () => {
    const { info, press, drop } = appliance('dryer', undefined, true)
    const options = (id: string) => (info.config!.components['target_' + id] as { options?: string[] }).options!
    press('target_course', 'AI Dry')
    assert.deepEqual(options('dry_level'), ['Automatic'])
    assert.deepEqual(options('mode'), ['Automatic'])
    press('target_course', 'Easy Care')
    assert.deepEqual(options('dry_level'), ['Automatic', 'Iron', 'Cupboard'])
    press('target_course', 'Eco')
    assert.deepEqual(options('mode'), ['Automatic', 'Efficiency', 'Turbo'])
    assert.ok(!options('course').includes('Drum Care'))
    press('target_course', 'Crease Prevention')
    assert.deepEqual(options('wrinkle_care'), ['Automatic'])
    press('target_course', 'Warm Air')
    assert.deepEqual(options('mode'), ['Automatic', 'Efficiency', 'Turbo'])
    for (const course of ['Air Dry', 'Warm Air', 'Timed Dry', 'Rack Dry']) {
        press('target_course', course)
        assert.ok(options('time_dry').includes('20 min'))
        assert.ok(options('time_dry').includes('180 min'))
    }
    assert.deepEqual(options('time_dry'), [
        'Automatic',
        ...[20, 30, 40, 50, 60, 80, 100, 120, 150, 180].map((n) => n + ' min'),
    ])
    assert.throws(() => apply(dryer, 21, { time_dry: '70 min' }, true))
    drop()
})

test('each model owns its dial and Cycle List Edit options, with no cross-device or instance leakage', () => {
    for (const model of [washer, dryer]) {
        const { course } = model
        assert.equal(new Set(course.options.map((name) => course.unmap(name))).size, course.options.length)
        for (const name of course.options) {
            const code = course.unmap(name)!
            assert.equal(course.map(code), name)
            if (['Drum clean', 'Drum Care'].includes(name)) {
                assert.throws(() => operation(model, 'start', code))
                assert.throws(() => apply(model, code, {}, true))
                continue
            }
            const fields = model.choices(code)!
            for (const [id, field] of Object.entries(fields)) {
                for (const value of Object.values(field.values)) {
                    assert.doesNotThrow(() => apply(model, code, { [id]: value }, true))
                }
            }
        }
        const standard = appliance(model.key)
        const extended = appliance(model.key, undefined, true)
        const options = (device: typeof standard) =>
            (device.info.config!.components.course as { options?: string[] }).options
        assert.deepEqual(options(standard), course.options)
        assert.deepEqual(options(extended), course.options)
        standard.drop()
        extended.drop()
    }
})
test('Cotton readback needs every selected option and never retries a write', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, press, state, drop } = appliance('washer', undefined, true)
    calibrate()
    press('target_course', 'Cotton')
    press('target_temp', '30 °C')
    press('target_spin', '800 rpm')
    press('target_soil', 'Light')
    press('target_rinse', 'Rinse+')
    press('target_prewash', 'On')
    press('apply_settings')
    const r = record('washer', 1, 46, 0, true)
    r[1] = 1
    r[2] = 2
    r[4] = 4
    r[27] = 2
    dev.inject(frame('washer', r))
    assert.equal(state.ready_start, 'offline')
    assert.match(String(state.result), /Waiting/)
    r[34] = 0x40
    dev.inject(frame('washer', r))
    t.mock.timers.tick(2500)
    assert.match(String(state.result), /settings match/)
    assert.equal(dev.outbox.length, 2)
    drop()
})
test('an unconfirmed dryer setting names the mismatch and prevents Start until cleared', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, press, state, drop } = appliance('dryer', undefined, true)
    calibrate()
    press('target_course', 'Mixed Fabric')
    press('target_dry_level', 'Iron')
    press('target_mode', 'Efficiency')
    press('target_wrinkle_care', 'On')
    press('target_damp', 'On')
    press('apply_settings')
    const r = record('dryer', 1, 6, 0, true)
    r[1] = 1
    r[2] = 2
    r[24] = 0x68
    dev.inject(frame('dryer', r))
    t.mock.timers.tick(1000)
    assert.match(String(state.result), /Waiting/)
    r[24] = 0x28
    dev.inject(frame('dryer', r))
    t.mock.timers.tick(16000)
    assert.match(String(state.result), /Unconfirmed: Damp alert$/)
    assert.equal(state.ready_start, 'offline')
    assert.equal(dev.outbox.length, 2)
    press('reset')
    assert.equal(state.ready_start, 'online')
    drop()
})

test('partial E6 rejection names the rejected settings and keeps the accepted soil reading', () => {
    const { dev, calibrate, press, state, drop } = appliance('washer', undefined, true)
    calibrate()
    press('target_course', 'Cotton')
    press('target_temp', '30 °C')
    press('target_spin', '800 rpm')
    press('target_soil', 'Light')
    press('target_rinse', 'Rinse+')
    press('apply_settings')
    dev.inject(AABBDevice.frame(Buffer.from('20e6000201ff060a001f1021fe1e0020067f00', 'hex')))
    const r = record('washer', 1, 46, 0, true)
    r[1] = 1
    r[2] = 3
    r[4] = 9
    r[27] = 1
    dev.inject(frame('washer', r))
    assert.equal(state.soil, 'Light')
    assert.match(String(state.result), /Rejected: Spin, Rinse$/)
    assert.equal(state.ready_start, 'offline')
    assert.equal(dev.outbox.length, 2)
    drop()
})

test('Cotton uses X7 field values, including the rinse option rather than its count', () => {
    const body = apply(washer, 46, { temp: '30 °C', spin: '800 rpm', soil: 'Light', rinse: 'Rinse+' }, true)
    assert.equal(body.toString('hex'), 'f0e5000201ff060a2e1f0221041e01200f7f0000')
    assert.deepEqual(
        { ...washer.choices(46)?.rinse.values },
        {
            0: 'No rinse',
            14: 'Rinse',
            15: 'Rinse+',
            16: 'Rinse++',
            18: 'Rinse & Hold',
            19: 'Rinse+ & Hold',
        },
    )
    assert.throws(() => apply(washer, 94, { spin: '1000 rpm' }, true))
    assert.throws(() => apply(washer, 75, { temp: 'Cold' }, true))
})

test('F4X7011TBB confirms the Cotton edge values from standby reports', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, press, state, drop } = appliance('washer', undefined, true)
    calibrate()
    for (const [targets, fields, count, switches, steam] of [
        [{ temp: '30 °C', spin: '800 rpm', soil: 'Light', rinse: 'Rinse+' }, [1, 2, 15, 4], 2, 0, 0],
        [{ temp: 'Cold', spin: 'No spin', soil: 'Heavy', rinse: 'Rinse++', prewash: 'On' }, [5, 8, 16, 12], 3, 64, 0],
        [{ steam: 'On' }, [3, 3, 14, 9], 1, 0, 16],
        [{ turbo: 'On', spin: '1000 rpm', rinse: 'Rinse+ & Hold' }, [3, 3, 19, 6], 5, 32, 0],
    ] as const) {
        press('target_course', 'Cotton')
        for (const [field, label] of Object.entries(targets)) press('target_' + field, label)
        press('apply_settings')
        assert.match(String(state.result), /Waiting/)
        const r = record('washer', 1, 46, 0, true)
        r.set(fields, 1)
        r[27] = count
        r[34] = switches
        r[35] = steam
        dev.inject(frame('washer', r))
        t.mock.timers.tick(4000)
        assert.match(String(state.result), /settings match/)
    }
    assert.equal(dev.outbox.length, 5)
    drop()
})
test('RHX7010TBB confirms Mixed Fabric, Cotton and Timed Dry without starting', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, press, state, drop } = appliance('dryer', undefined, true)
    calibrate()
    for (const [name, code, targets, level, mode, flags, minutes] of [
        ['Mixed Fabric', 6, { mode: 'Efficiency', dry_level: 'Iron', wrinkle_care: 'On' }, 1, 2, 8, 0],
        ['Cotton', 7, { dry_level: 'Cupboard', damp: 'On' }, 3, 3, 64, 150],
        ['Timed Dry', 21, { time_dry: '80 min' }, 0, 3, 0, 80],
    ] as const) {
        press('target_course', name)
        for (const [field, label] of Object.entries(targets)) press('target_' + field, label)
        press('apply_settings')
        assert.match(String(state.result), /Waiting/)
        const r = record('dryer', 1, code, minutes, true)
        r[1] = level
        r[2] = mode
        r[24] = flags
        r.writeUInt16BE(minutes, 11)
        dev.inject(frame('dryer', r))
        t.mock.timers.tick(4000)
        assert.match(String(state.result), /settings match/)
        assert.equal(state.status, 'Standby')
    }
    assert.equal(dev.outbox.length, 4)
    drop()
})

test('the first AI Wash report can carry Remote Start over from sleep', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const { dev, calibrate, status, press, state, drop } = appliance('washer')
    calibrate()
    status(0, 46, 0, true)
    assert.equal(state.remote_start, 'ON')
    const before = dev.outbox.length
    status(1, 114, 0, true)
    assert.equal(state.status, 'Standby')
    assert.equal(state.ready_start, 'offline')
    assert.equal(state.remote_start, 'None')
    press('start')
    press('target_course', 'Cotton')
    assert.equal(state.ready_apply_settings, 'offline')
    press('apply_settings')
    assert.equal(dev.outbox.length, before)
    t.mock.timers.tick(464)
    status(1, 114, 0, false)
    t.mock.timers.tick(2000)
    status(1, 114, 0, false)
    assert.equal(state.ready_start, 'offline')
    assert.equal(state.remote_start, 'OFF')
    assert.equal(dev.outbox.length, before)
    drop()
})

test('power on from Quiet needs a settled washer report even when Remote Start returns', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
    const one = appliance('washer')
    one.calibrate()
    one.status(0, 46, 0, true)
    one.drop()
    const { dev, status, press, state, last, drop } = appliance('washer', one.dev.id)
    t.mock.timers.tick(16000)
    press('power_on')
    assert.equal(last(), 'f0a10100')
    t.mock.timers.tick(12000)
    status(1, 114, 0, false)
    t.mock.timers.tick(194)
    status(1, 114, 0, true)
    assert.equal(state.ready_start, 'offline')
    assert.equal(state.result, 'Power on confirmed by appliance')
    const before = dev.outbox.length
    t.mock.timers.tick(7000)
    assert.equal(dev.outbox.length, before + 1)
    assert.match(last()!, /^f0ed/)
    assert.equal(state.ready_start, 'offline')
    assert.equal(state.remote_start, 'None')
    status(1, 114, 0, true)
    assert.equal(state.ready_start, 'online')
    assert.equal(state.remote_start, 'ON')
    assert.equal(dev.outbox.length, before + 1)
    drop()
})

for (const from of ['Off', 'Sleep']) {
    test(`dryer requires a fresh Remote Start report after ${from}, including a quiet reconnect`, (t) => {
        t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000000 })
        const one = appliance('dryer')
        one.calibrate()
        const asleep = record('dryer', 0, 7, 0, true)
        if (from === 'Sleep') asleep[26] |= 0x02
        one.dev.inject(frame('dryer', asleep))
        assert.equal(one.state.last_power, from)
        one.drop()
        const { dev, status, press, state, drop } = appliance('dryer', one.dev.id, true)
        t.mock.timers.tick(16000)
        assert.equal(state.ready_power_on, 'online')
        press('power_on')
        t.mock.timers.tick(7000)
        status(1, 28, 0, true)
        assert.equal(state.remote_start, 'None')
        assert.equal(state.ready_start, 'offline')
        const before = dev.outbox.length
        press('start')
        press('target_course', 'Cotton')
        assert.equal(state.ready_apply_settings, 'offline')
        press('apply_settings')
        assert.equal(dev.outbox.length, before)
        t.mock.timers.tick(1999)
        status(1, 28, 0, true)
        assert.equal(state.remote_start, 'None')
        t.mock.timers.tick(2001)
        assert.equal(state.ready_start, 'offline')
        status(1, 28, 0, false)
        assert.equal(state.remote_start, 'OFF')
        assert.equal(state.ready_start, 'offline')
        press('reset')
        status(1, 28, 0, true)
        assert.equal(state.remote_start, 'ON')
        assert.equal(state.ready_start, 'online')
        drop()
    })
}
