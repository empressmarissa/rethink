import type { Device } from '../thinq2/device'
import type { Machine, Status } from './x7_common'
export type History = { last_power?: Status['power']; last_report?: string; last_alert?: string; alert_time?: string }
export const remote = {
    washer: { offsets: [37, 38, 39, 40, 41, 42, 43, 44], mask: 0x10 },
    dryer: { offsets: [26, 27], mask: 0x40 },
}

export type Profile = { id: string; offset: number }
export type Store = {
    load(key: Machine, id: string): { profile?: Profile; history?: History }
    save(key: Machine, id: string, profile: Profile | undefined, history: History): void
}

// A firmware or device change requires a new panel check. Retain the verified
// position across Wi-Fi reconnects, and keep it separate for every appliance.
export function identity(device: Device) {
    return JSON.stringify([
        device.id,
        device.meta.modelId,
        device.meta.swVersion,
        device.deployAppInfo?.appVersion,
        device.deployAppInfo?.protocolVer,
    ])
}
const cache = new Map<string, ReturnType<Store['load']>>()
export const memory: Store = {
    load: (_, id) => cache.get(id) ?? {},
    save: (_, id, profile, history) => cache.set(id, { profile, history: { ...history } }),
}

export type Check = { course: number; seq: number; until: number; step: 1 | 2; possible: number[] }
export function check(key: Machine, r: Buffer, seq: number, prior: Check | undefined, now: number): Check | number {
    const { offsets, mask } = remote[key]
    const base = { course: r[20], seq, until: now + 180000 }
    if (!prior) return { ...base, step: 1, possible: offsets.filter((n) => !(r[n] & mask)) }
    if (seq <= prior.seq || prior.course !== r[20] || prior.until < now)
        throw Error('Wait for a new report on the same programme')
    if (prior.step === 1) {
        const possible = prior.possible.filter((n) => r[n] & mask)
        if (!possible.length) throw Error('No matching signal. Check that Remote Start is on')
        return { ...base, step: 2, possible }
    }
    const matches = prior.possible.filter((n) => !(r[n] & mask))
    if (matches.length !== 1) throw Error('Signal unclear. Turn Remote Start off and check again')
    return matches[0]
}
