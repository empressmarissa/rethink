import { Enum } from '@/util/enum'
import type { Connection } from '../homeassistant'
import type { Device as Thinq2Device } from '../thinq2/device'
import type { Metadata } from '../thinq'
import X7Device, { type Model, type Status } from './x7_common'
import { SPINS, TEMPERATURES } from './washer_common'
import { toggle, word, write, type Choices } from './x7_settings'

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

// F4X7011TBB manual pp. 25–27, in manual order. The dial can be customised.
// Only OBSERVED names have been confirmed against this panel.
export const COURSES = Enum.of({
    'AI Wash': 114,
    Cotton: 46,
    'Eco 40-60': 19,
    'TurboWash 39': 122,
    'Mixed Fabric': 43,
    'Quick 14': 75,
    Delicates: 22,
    'Easy Care': 29,
    'Hand/Wool': 94,
    'Microplastic care': 136,
    Activewear: 79,
    'Allergy care': 4,
    // Additional programmes in Settings → Cycle List Edit
    'Cold wash': 17,
    'Rinse+Spin': 55,
    'Spin Only': 78,
    'Rainy days': 106,
    Towels: 84,
    Duvet: 27,
    'Silent wash': 66,
    'Baby steam care': 7,
    'Sleeve hems and collars': 169,
    'Bed sheets': 129,
    'Down jacket': 115,
    // Maintenance, read-only
    'Drum clean': 85,
})
const OBSERVED = [
    'Cotton',
    'AI Wash',
    'Quick 14',
    'Hand/Wool',
    'Drum clean',
] as const satisfies readonly (typeof COURSES.options)[number][]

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

// Max adjustable temperature in °C (0 for fixed), max spin in rpm,
// optional Steam, TurboWash and Pre Wash. Mandatory options stay with
// the firmware. F4X70**T*B manual pp. 25–30.
type WashCourse = Exclude<(typeof COURSES.options)[number], 'Drum clean'>
const LIMITS: Record<WashCourse, [number, number, string]> = {
    'AI Wash': [60, 1400, 's'],
    Cotton: [95, 1400, 'stp'],
    'Eco 40-60': [0, 1400, 'tp'],
    'TurboWash 39': [60, 1400, 'sp'],
    'Mixed Fabric': [60, 1400, 'stp'],
    'Quick 14': [40, 1400, ''],
    Delicates: [40, 800, 't'],
    'Easy Care': [60, 1400, 'stp'],
    'Hand/Wool': [40, 800, ''],
    'Microplastic care': [40, 1400, ''],
    Activewear: [40, 800, 't'],
    'Allergy care': [0, 1400, ''],
    'Cold wash': [0, 1400, 'p'],
    'Rinse+Spin': [0, 1400, ''],
    'Spin Only': [0, 1400, ''],
    'Rainy days': [95, 1400, 'stp'],
    Towels: [95, 1400, 'stp'],
    Duvet: [40, 1000, 't'],
    'Silent wash': [60, 1000, 'st'],
    'Baby steam care': [0, 1000, ''],
    'Sleeve hems and collars': [0, 1400, 'stp'],
    'Bed sheets': [40, 1000, 't'],
    'Down jacket': [40, 1000, ''],
}

// The VCE write table uses Cold = 9. Reuse shared labels for the
// supported temperatures and spin speeds, never their monitor codes.
const temperatures = [1, 2, 3, 4, 6, 7].map((n): [number, string] => [n === 1 ? 9 : n, TEMPERATURES.map(n)!])
const spins = [1, 2, 5, 7, 9, 10].map((n): [number, string] => [n, SPINS.map(n)!])
function choices(code: number): Choices | undefined {
    const name = COURSES.map(code)
    if (!name || name === 'Drum clean') return
    const [maxTemp, maxSpin, flags] = LIMITS[name]
    const fields: Choices = {}
    if (maxTemp) {
        const available = temperatures.filter(([id, label]) =>
            id === 9 ? name !== 'Quick 14' : parseInt(label) <= maxTemp,
        )
        fields.temp = { label: 'Water temperature', values: Object.fromEntries(available), wire: 31 }
    }
    const spin = spins.filter(([id, label]) =>
        id === 1 ? name !== 'Quick 14' && name !== 'TurboWash 39' : parseInt(label) <= maxSpin,
    )
    fields.spin = { label: 'Spin', values: Object.fromEntries(spin), wire: 33 }
    if (name !== 'Rinse+Spin' && name !== 'Spin Only') {
        fields.soil = { label: 'Soil level', values: SOIL.forward, wire: 30 }
        fields.rinse = { label: 'Rinse', values: RINSE.forward, wire: 32 }
    }
    if (flags.includes('s')) fields.steam = { label: 'Steam', values: toggle, wire: 62 }
    if (flags.includes('t')) fields.turbo = { label: 'TurboWash', values: toggle, wire: 53, reading: 'turbo_wash' }
    if (flags.includes('p')) fields.prewash = { label: 'Prewash', values: toggle, wire: 52, reading: 'pre_wash' }
    return fields
}
const DELAY = {
    wire: 127,
    min: 3,
    max: 19,
    valid: (n: number) => Number.isInteger(n) && n >= DELAY.min && n <= DELAY.max,
}

export const MODEL: Model = {
    key: 'washer',
    family: 0x20,
    length: RECORD_LENGTH,
    statuses: STATUS.options,
    course: COURSES,
    observed: OBSERVED,
    choices,
    active: [
        'Washing',
        'Filling',
        'Soaking',
        'Rinsing',
        'Spinning',
        'Detecting',
        'Dosing',
        'Pre-wash',
        'Rinse hold',
        'Steam',
    ],
    remote: { offsets: [37, 38, 39, 40, 41, 42, 43, 44], mask: 0x10 },
    panelFields: [1, 2, 3, 4, 5, 20, 26, 27, 28, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44],
    delay: DELAY,
    powerOn: () => Buffer.from('f0a10100', 'hex'),
    resume: () =>
        write([
            [68, 0],
            [3, 3],
        ]),
    start: (code, delay) => write(delay ? [[10, code], word(DELAY.wire, delay * 60), [3, 1]] : [[3, 1]]),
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
}

export default class Device extends X7Device {
    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        super(HA, thinq, meta, { ...MODEL })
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
