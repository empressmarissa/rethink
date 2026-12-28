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

// RHX7010TBB manual pp. 21–25. Only include a programme with a known
// or documented candidate ID. Keep unconfirmed codes behind extended mode.
export const COURSES = Enum.of({
    'AI Dry': 28,
    Cotton: 7,
    Eco: 25,
    TurboDry: 38, // rec[5] is 58 here, but the selected course at rec[20] is 38.
    'Mixed Fabric': 6,
    'Easy Care': 5,
    Wool: 11,
    'Timed Dry': 21,
    Activewear: 8,
    'Allergy care': 16,
    // Additional programmes in Settings → Cycle List Edit
    Towels: 2,
})
const OBSERVED = [
    'AI Dry',
    'Cotton',
    'TurboDry',
    'Mixed Fabric',
    'Timed Dry',
] as const satisfies readonly (typeof COURSES.options)[number][]

// Only offer adjustable options for this programme. RHX7010T*B manual
// pp. 21–28. Fixed options stay with the dryer. Candidate field IDs
// are from the SDH protocol notes and need separate write checks.
const duration = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [20 + 10 * i, 20 + 10 * i + ' min']))
function choices(code: number): Choices | undefined {
    const name = COURSES.map(code)
    if (!name) return
    const fields: Choices = {}
    if (['Eco', 'Mixed Fabric', 'Easy Care'].includes(name))
        fields.mode = { label: 'Dry mode', values: MODE.forward, wire: 31, reading: 'dry_mode' }
    if (['Cotton', 'Eco', 'Mixed Fabric', 'Easy Care'].includes(name)) {
        const levels = name === 'Easy Care' ? { 1: 'Iron', 3: 'Cupboard' } : LEVEL.forward
        fields.dry_level = { label: 'Dry level', values: levels, wire: 30 }
        fields.damp = { label: 'Damp alert', values: toggle, wire: 52, reading: 'damp_alert' }
    }
    fields.wrinkle_care = { label: 'Anti crease', values: toggle, wire: 15 }
    if (name === 'Timed Dry') fields.time_dry = { label: 'Timed dry', values: duration, wire: 112, width: 2 }
    return fields
}

export const MODEL: Model = {
    key: 'dryer',
    family: 0x30,
    length: RECORD_LENGTH,
    statuses: [...STATES_UP.options, 'Sleep'],
    course: COURSES,
    observed: OBSERVED,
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
        dry_level: {
            name: 'Dry level',
            icon: 'mdi:water-percent',
            options: LEVEL.options,
            read: (r) => LEVEL.map(r[1]),
        },
        dry_mode: {
            name: 'Dry mode',
            icon: 'mdi:tumble-dryer',
            options: MODE.options,
            read: (r) => MODE.map(r[2]),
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
