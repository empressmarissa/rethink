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
