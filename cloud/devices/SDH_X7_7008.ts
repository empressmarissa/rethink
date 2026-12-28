import { Enum } from '@/util/enum'
import type { Connection } from '../homeassistant'
import type { Device as Thinq2Device } from '../thinq2/device'
import type { Metadata } from '../thinq'
import { STATES_UP } from './dryer_common'
import X7Device, { type Model, type Status } from './x7_common'
import { toggle, write, type Choices } from './x7_settings'

// RHX7010TBB. The 51-byte record starts with zero. Its panel programme
// is at byte 20, unlike byte 5 on BDH_D30007_US.
const RECORD_LENGTH = 51
const DELAY_OFFSET = 7
const REMAIN_TIME_OFFSET = 9
const STATE_OFFSET = 13
const COURSE_OFFSET = 20
const FLAGS_OFFSET = 26
const FLAG_SLEEP = 0x02
const FLAG_DELAYED = 0x08
const POWER_OFFSET = 27
const POWER_ON = 0x80

// The Cotton level loop is Cupboard, Extra, Iron, Cupboard. Mixed
// Fabric alternates between Turbo and Efficiency. Dryers using the
// shared US DRY_LEVELS labels report different numbers.
const LEVEL = Enum.of({ Iron: 1, Cupboard: 3, Extra: 5 })
const MODE = Enum.of({ Efficiency: 2, Turbo: 3 })
const REPORTED_MODE = Enum.of({ Off: 0, ...MODE.toCodes() })

// RHX7010TBB manual pp. 21–25. All codes were observed in standby
// across two different Cycle List Edit selections. The selected programme
// is at byte 20 even when byte 5 differs, as on AI Dry (44 vs 28).
export const COURSES = Enum.of({
    'AI Dry': 28,
    Cotton: 7,
    Eco: 25,
    TurboDry: 38, // rec[5] is 58 here, but the selected course at rec[20] is 38.
    'Mixed Fabric': 6,
    'Quick 30': 9,
    Delicates: 10,
    'Easy Care': 5,
    Wool: 11,
    'Timed Dry': 21,
    Activewear: 8,
    'Allergy care': 16,
    'Drum Care': 19, // Maintenance, read-only
    // Additional programmes in Settings → Cycle List Edit
    'Air Dry': 13,
    'Super Dry': 17,
    'Easy Ironing': 35, // rec[5] is 51
    'Rainy Days': 34, // rec[5] is 50
    Towels: 2,
    Duvet: 4,
    'Bedding Refresh': 15,
    'Warm Air': 14,
    'Crease Prevention': 114,
    'Rack Dry': 12,
    'Down Jacket Refresh': 20,
})

// Only offer adjustable options for this programme. RHX7010T*B manual
// pp. 21–28. Fixed options stay with the dryer. Candidate field IDs
// are from the SDH protocol notes and need separate write checks.
const timed = ['Timed Dry', 'Air Dry', 'Warm Air', 'Rack Dry']
const duration: Record<number, string> = Object.fromEntries(
    [20, 30, 40, 50, 60, 80, 100, 120, 150, 180].map((minutes) => [minutes, minutes + ' min']),
)
function choices(code: number): Choices | undefined {
    const name = COURSES.map(code)
    if (!name || name === 'Drum Care') return
    const fields: Choices = {}
    if (['Eco', 'Mixed Fabric', 'Easy Care', 'Warm Air'].includes(name))
        fields.mode = { label: 'Dry mode', values: MODE.forward, wire: 31, reading: 'dry_mode' }
    if (['Cotton', 'Eco', 'Mixed Fabric', 'Easy Care'].includes(name)) {
        const levels = name === 'Easy Care' ? { 1: 'Iron', 3: 'Cupboard' } : LEVEL.forward
        fields.dry_level = { label: 'Dry level', values: levels, wire: 30 }
        fields.damp = { label: 'Damp alert', values: toggle, wire: 52, reading: 'damp_alert' }
    }
    if (name !== 'Crease Prevention') fields.wrinkle_care = { label: 'Anti crease', values: toggle, wire: 15 }
    if (timed.includes(name)) fields.time_dry = { label: 'Timed dry', values: duration, wire: 112, width: 2 }
    return fields
}

export const MODEL: Model = {
    key: 'dryer',
    family: 0x30,
    length: RECORD_LENGTH,
    statuses: [...STATES_UP.options, 'Sleep'],
    course: COURSES,
    observed: COURSES.options,
    choices,
    active: ['Drying', 'Detecting'],
    remote: { offsets: [26, 27], mask: 0x40 },
    panelFields: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
    errorOffset: 15,
    powerOn: () => write([[2, 1]]),
    resume: () => write([[3, 3]]),
    start: (code) =>
        write([
            [10, code],
            [3, 1],
        ]),
    readings: {
        time_dry: {
            name: 'Timed dry duration',
            icon: 'mdi:timer-outline',
            unit: 'min',
            read: (r) => {
                // In standby both timer fields follow the selected minutes.
                // Byte 4 wraps to zero at 60. Never reuse the running countdown.
                const minutes = r.readUInt16BE(11)
                const name = COURSES.map(r[COURSE_OFFSET])
                if (
                    !name ||
                    !timed.includes(name) ||
                    STATES_UP.map(r[STATE_OFFSET]) !== 'Standby' ||
                    r[FLAGS_OFFSET] & FLAG_DELAYED ||
                    r.readUInt16BE(REMAIN_TIME_OFFSET) !== minutes ||
                    !duration[minutes]
                )
                    return
                return String(minutes)
            },
        },
        dry_level: {
            name: 'Dry level',
            icon: 'mdi:water-percent',
            options: LEVEL.options,
            read: (r) => LEVEL.map(r[1]),
        },
        dry_mode: {
            name: 'Dry mode',
            icon: 'mdi:tumble-dryer',
            options: REPORTED_MODE.options,
            read: (r) =>
                r[2] === 0 && COURSES.map(r[COURSE_OFFSET]) !== 'Air Dry' ? undefined : REPORTED_MODE.map(r[2]),
        },
        damp_alert: { name: 'Damp alert', icon: 'mdi:water-alert', read: (r) => (r[24] & 0x40 ? 'ON' : 'OFF') },
        wrinkle_care: { name: 'Anti crease', icon: 'mdi:hanger', read: (r) => (r[24] & 0x08 ? 'ON' : 'OFF') },
    },
}

export default class Device extends X7Device {
    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        super(HA, thinq, meta, { ...MODEL })
    }
    protected decode(record: Buffer): Status | undefined {
        const status = STATES_UP.map(record[STATE_OFFSET])
        if (!status || record[0] !== 0 || (status !== 'Off' && !(record[POWER_OFFSET] & POWER_ON))) return
        if (status === 'Off') {
            const power = record[FLAGS_OFFSET] & FLAG_SLEEP ? 'Sleep' : 'Off'
            return { phase: power, power, code: 0 }
        }
        const phase = status === 'Standby' && record[FLAGS_OFFSET] & FLAG_DELAYED ? 'Delayed' : status
        const minutes = record.readUInt16BE(phase === 'Delayed' ? DELAY_OFFSET : REMAIN_TIME_OFFSET)
        if (minutes > 24 * 60) return
        // AI Dry can reach End with one minute still in the timer field.
        const hidden = ['Standby', 'Detecting', 'Error', 'End'].includes(phase)
        return { phase, power: 'On', code: record[COURSE_OFFSET], remaining: hidden ? undefined : minutes }
    }
}
