import { Enum } from '@/util/enum'
import type { Connection } from '../homeassistant'
import type { Device as Thinq2Device } from '../thinq2/device'
import type { Metadata } from '../thinq'
import X7Device, { type Status } from './x7_common'

// F4X7011TBB. Unlike VCDWL2QEUK this washer has 71-byte records. The
// programme is repeated in the same record, including when switched off.
const RECORD_LENGTH = 71
const COURSE_OFFSET = 5
const REMAIN_TIME_OFFSET = 13
const REPEATED_COURSE_OFFSET = 20
const STATE_OFFSET = 21

// Cotton panel checks: change one setting at a time through the entire
// loop. These are status values, not the indices used in field writes.
// No spin is 12 here, not zero as on some superficially similar models.
const SOIL = Enum.of({ Light: 1, Medium: 3, Heavy: 5 })
// Both byte 3 and byte 27 change with Rinse. The latter consistently
// carries the panel indices 1, 2, 3, 4, 5, 0 as the options cycle.
const RINSE = Enum.of({ Rinse: 1, 'Rinse+': 2, 'Rinse++': 3, 'Rinse & Hold': 4, 'Rinse+ & Hold': 5, 'No rinse': 0 })
const TEMP = Enum.of({ Cold: 8, '20 °C': 1, '30 °C': 2, '40 °C': 3, '60 °C': 5, '95 °C': 6 })
const SPIN = Enum.of({ 'No spin': 12, '400 rpm': 1, '800 rpm': 4, '1000 rpm': 6, '1200 rpm': 8, '1400 rpm': 9 })

const COURSE = Enum.of({
    Cotton: 0x2e,
    'AI Wash': 0x72,
    'Quick 14': 0x4b,
    'Hand/Wool': 0x5e,
    'Drum clean': 0x55,
})

// Washer state codes differ across models. The maintenance cycle uses
// its own running state. The same label can occur under several codes.
const STATUS = Enum.of({
    Off: 0,
    Standby: [1, 27],
    Paused: [2, 28, 35],
    Detecting: [3, 37, 40],
    Filling: 5,
    Dosing: 6,
    Delayed: 7,
    Soaking: 8,
    'Pre-wash': 9,
    Washing: [11, 29, 38],
    Rinsing: [12, 39],
    'Rinse hold': 13,
    Spinning: 14,
    End: [16, 42],
    Error: 23,
    'Drum clean': 41,
    Steam: 43,
    Cleaning: 48,
    Waiting: 49,
})

export default class Device extends X7Device {
    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        super(HA, thinq, meta, {
            key: 'washer',
            family: 0x20,
            length: RECORD_LENGTH,
            statuses: STATUS.options,
            course: COURSE,
            readings: {
                soil: { name: 'Soil', icon: 'mdi:tshirt-crew', options: SOIL.options, read: (r) => SOIL.map(r[1]) },
                rinse: { name: 'Rinse', icon: 'mdi:waves', options: RINSE.options, read: (r) => RINSE.map(r[27]) },
                turbo_wash: { name: 'TurboWash', icon: 'mdi:fast-forward', read: (r) => (r[34] & 0x20 ? 'ON' : 'OFF') },
                pre_wash: { name: 'Pre wash', icon: 'mdi:washing-machine', read: (r) => (r[34] & 0x40 ? 'ON' : 'OFF') },
                steam: { name: 'Steam', icon: 'mdi:weather-fog', read: (r) => (r[35] & 0x10 ? 'ON' : 'OFF') },
                temp: {
                    name: 'Temperature',
                    icon: 'mdi:thermometer',
                    options: TEMP.options,
                    read: (r) => TEMP.map(r[2]),
                },
                spin: { name: 'Spin', icon: 'mdi:autorenew', options: SPIN.options, read: (r) => SPIN.map(r[4]) },
            },
        })
    }
    protected decode(record: Buffer): Status | undefined {
        const phase = STATUS.map(record[STATE_OFFSET])
        const course = record[COURSE_OFFSET]
        if (!phase || course !== record[REPEATED_COURSE_OFFSET] || (phase !== 'Off' && !course)) return
        const minutes = record.readUInt16BE(REMAIN_TIME_OFFSET)
        if (minutes > 30 * 60 + 59) return
        // Standby can carry an estimate the panel never displays. Off retains
        // a frozen copy of the last programme and timer.
        const off = phase === 'Off'
        const hidden = off || ['Standby', 'Detecting', 'Error', 'Delayed'].includes(phase)
        return { phase, power: off ? 'Off' : 'On', code: off ? 0 : course, remaining: hidden ? undefined : minutes }
    }
}
