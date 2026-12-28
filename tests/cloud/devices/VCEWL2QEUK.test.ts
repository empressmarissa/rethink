import { test } from 'node:test'
import assert from 'node:assert/strict'
import AABBDevice from '@/cloud/devices/aabb_device'
import { setup, frame, record } from '@/tests/helpers/x7'

test('VCEWL2QEUK rejects a dryer device type', () => {
    const { info, dev, drop } = setup('washer', undefined, '202')
    assert.equal(info, undefined)
    assert.equal(dev.outbox.length, 0)
    drop()
})
test('VCEWL2QEUK reads only the current programme and hides the idle estimate', () => {
    const { dev, state, drop, info } = setup('washer')
    assert.equal(dev.outbox.length, 1)
    const cotton = record('washer', 1, 46, 36)
    const wool = record('washer', 1, 94, 36)
    dev.inject(frame('washer', cotton))
    assert.equal(state.course, 'Cotton')
    assert.equal(state.power, 'ON')
    assert.equal(state.remaining_time, 'None')
    dev.inject(frame('washer', wool, cotton))
    assert.equal(state.course, 'Hand/Wool')
    const bad = frame('washer', cotton)
    bad[21] ^= 1
    dev.inject(bad)
    assert.equal(state.course, 'Hand/Wool')
    dev.inject(AABBDevice.frame(Buffer.concat([Buffer.from([32, 235]), cotton])))
    assert.equal(state.course, 'Cotton')
    wool[5] = 11
    dev.inject(frame('washer', wool))
    dev.inject(frame('washer', Buffer.alloc(64)))
    assert.notEqual(state.course, 'Hand/Wool')
    drop()
    assert.equal(info.availability, 'offline')
})
test('VCEWL2QEUK suppresses frozen programme and time after Drum clean', () => {
    const { status, state, drop } = setup('washer')
    status(41, 85, 72)
    assert.equal(state.course, 'Drum clean')
    assert.equal(state.remaining_time, 72)
    status(41, 85, 70)
    assert.equal(state.remaining_time, 70)
    status(0, 85, 70)
    assert.equal(state.power, 'OFF')
    assert.equal(state.remaining_time, 'None')
    assert.equal(state.course, 'None')
    drop()
})

test('F4X7011TBB Cotton reports panel settings separately from write indices', () => {
    const { dev, state, drop } = setup('washer')
    const cotton = record('washer', 1, 46, 0)
    cotton.set([3, 3, 14, 9], 1)
    cotton[27] = 1
    const report = () => dev.inject(frame('washer', cotton))
    report()
    assert.equal(state.temp, '40 °C')
    assert.equal(state.spin, '1400 rpm')
    assert.equal(state.rinse, 'Rinse')
    assert.equal(state.soil, 'Medium')
    for (const [index, field, values, labels] of [
        [2, 'temp', [5, 6, 8, 1, 2, 3], ['60 °C', '95 °C', 'Cold', '20 °C', '30 °C', '40 °C']],
        [4, 'spin', [12, 1, 4, 6, 8, 9], ['No spin', '400 rpm', '800 rpm', '1000 rpm', '1200 rpm', '1400 rpm']],
        [1, 'soil', [5, 1, 3], ['Heavy', 'Light', 'Medium']],
        [27, 'rinse', [2, 3, 4, 5, 0, 1], ['Rinse+', 'Rinse++', 'Rinse & Hold', 'Rinse+ & Hold', 'No rinse', 'Rinse']],
    ] as const) {
        values.forEach((value, i) => {
            cotton[index] = value
            if (index === 27) cotton[3] = [15, 16, 18, 19, 0, 14][i]
            report()
            assert.equal(state[field], labels[i])
        })
    }
    cotton[34] = 32
    cotton[4] = 6
    report()
    assert.equal(state.turbo_wash, 'ON')
    assert.equal(state.spin, '1000 rpm')
    cotton[34] = 64
    report()
    assert.equal(state.turbo_wash, 'OFF')
    assert.equal(state.pre_wash, 'ON')
    cotton[34] = 0
    cotton[35] = 16
    cotton[2] = 5
    report()
    assert.equal(state.steam, 'ON')
    assert.equal(state.temp, '60 °C')
    cotton[21] = 0
    report()
    assert.equal(state.temp, 'None')
    assert.equal(state.steam, 'None')
    drop()
})

test('F4X7011TBB recognises dial and Cycle List Edit programmes with their standby defaults', () => {
    const { dev, state, drop } = setup('washer')
    // Changing only the dial produced these course, temperature and spin
    // codes. The panel calls the maintenance programme Tub Clean.
    for (const [code, name, temperature, spin, degrees, rpm] of [
        [46, 'Cotton', 3, 9, 40, 1400],
        [94, 'Hand/Wool', 2, 4, 30, 800],
        [85, 'Drum clean', 5, 12, 60, 0],
        [19, 'Eco 40-60', 3, 9, 40, 1400],
        [122, 'TurboWash 39', 3, 8, 40, 1200],
        [43, 'Mixed Fabric', 3, 6, 40, 1000],
        [75, 'Quick 14', 1, 1, 20, 400],
        [22, 'Delicates', 1, 4, 20, 800],
        [29, 'Easy Care', 3, 9, 40, 1400],
        [78, 'Spin Only', 0, 9, undefined, 1400],
        [17, 'Cold wash', 8, 9, 0, 1400],
        [55, 'Rinse+Spin', 0, 9, undefined, 1400],
        [106, 'Rainy days', 3, 9, 40, 1400],
        [84, 'Towels', 3, 9, 40, 1400],
        [27, 'Duvet', 8, 6, 0, 1000],
        [66, 'Silent wash', 3, 4, 40, 800],
        [7, 'Baby steam care', 5, 6, 60, 1000],
        [169, 'Sleeve hems and collars', 5, 9, 60, 1400],
        [115, 'Down jacket', 1, 4, 20, 800],
        [114, 'AI Wash', 3, 9, 40, 1400],
        [136, 'Microplastic care', 3, 6, 40, 1000],
        [79, 'Activewear', 3, 4, 40, 800],
        [4, 'Allergy care', 5, 9, 60, 1400],
        [129, 'Bed sheets', 8, 6, 0, 1000],
    ] as const) {
        const r = record('washer', 1, code, 0)
        r[2] = temperature
        r[4] = spin
        dev.inject(frame('washer', r))
        assert.equal(state.course, name)
        assert.equal(state.temp, degrees === undefined ? 'None' : degrees === 0 ? 'Cold' : degrees + ' °C')
        assert.equal(state.spin, rpm === 0 ? 'No spin' : rpm + ' rpm')
    }
    drop()
})
