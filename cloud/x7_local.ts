// Optional HAOS mode for a previously paired washer and dryer.
// Keep deployment policy, pairing material and persisted data out of the
// normal MQTT handlers. No state is written in standard Rethink mode.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as net from 'node:net'
import { Broker, type PublishPacket, type Client } from './mqtt-broker'
import { DeviceAcceptor } from './thinq2/device'
import type { ClipDeployMessage, ClipRxMessage } from './thinq2/clip'
import type { Machine } from './devices/x7_common'
import type { History, Profile, Store } from './devices/x7_profile'
import { MODEL as washer } from './devices/VCEWL2QEUK'
import { MODEL as dryer } from './devices/SDH_X7_7008'
import { washerDiagnostics } from './washer_diagnostics'
const profiles = { washer, dryer }

const machines = ['washer', 'dryer'] as const
const model = { washer: 'VCEWL2QEUK', dryer: 'SDH_X7_7008' }
const type = { washer: '201', dryer: '202' }

function readJSON(dir: string, name: string) {
    return JSON.parse(readFileSync(resolve(dir, name), 'utf8'))
}

export class PairedLaundry implements Store {
    readonly observeWasher?: ReturnType<typeof washerDiagnostics>
    private readonly peers = new Map<string, Machine>()
    private readonly profiles: Record<Machine, Profile>
    private readonly histories: Record<Machine, History>
    constructor(
        private readonly dir: string,
        allowed: unknown,
        diagnosticsUntil?: unknown,
    ) {
        if (
            !Array.isArray(allowed) ||
            allowed.length !== 2 ||
            new Set(allowed).size !== 2 ||
            !allowed.every((ip) => typeof ip === 'string' && net.isIPv4(ip))
        )
            throw Error('Two different reserved IPv4 addresses required, washer first')
        this.profiles = readJSON(dir, 'remote.json')
        this.histories = readJSON(dir, 'power.json')
        for (const [index, key] of machines.entries()) {
            const profile = this.profiles[key]
            if (
                !profile ||
                !profiles[key].remote.offsets.includes(profile.offset) ||
                JSON.parse(profile.id)[1] !== model[key]
            )
                throw Error('Verified X7 profiles required')
            this.peers.set(allowed[index], key)
        }
        this.observeWasher = washerDiagnostics(diagnosticsUntil, this.profiles.washer)
    }

    accepts(address: string | undefined, deploy: ClipDeployMessage) {
        const key = address && this.peers.get(address)
        return (
            !!key &&
            deploy.kind === model[key] &&
            String(deploy.data?.appInfo?.DeviceType) === type[key] &&
            deploy.did === JSON.parse(this.profiles[key].id)[0]
        )
    }

    listen(server: net.Server, port: number) {
        // Apply the address check before TLS and HTTP route handling.
        return net
            .createServer((socket) => {
                if (!this.peers.has(socket.remoteAddress ?? '')) return socket.destroy()
                server.emit('connection', socket)
            })
            .listen(port, '0.0.0.0')
    }
    load(key: Machine, id: string) {
        const profile = this.profiles[key]
        if (profile.id !== id) return {}
        const h = this.histories[key]
        if (
            !h ||
            !['On', 'Sleep', 'Off'].includes(h.last_power ?? '') ||
            !(Date.parse(h.last_report ?? '') <= Date.now())
        )
            return { profile }
        const history: History = { last_power: h.last_power, last_report: h.last_report }
        if (
            ['End reported', 'Error reported'].includes(h.last_alert ?? '') &&
            Date.parse(h.alert_time ?? '') <= Date.now()
        ) {
            history.last_alert = h.last_alert
            history.alert_time = h.alert_time
        }
        return { profile, history }
    }
    private write(name: string, data: unknown) {
        const file = resolve(this.dir, name)
        writeFileSync(file + '.new', JSON.stringify(data), { mode: 0o600 })
        renameSync(file + '.new', file)
    }
    save(key: Machine, id: string, profile: Profile | undefined, history: History) {
        if (!profile || profile.id !== id || JSON.parse(this.profiles[key].id)[0] !== JSON.parse(id)[0]) return
        if (this.profiles[key] !== profile) {
            this.write('remote.json', { ...this.profiles, [key]: profile })
            this.profiles[key] = profile
        }
        this.histories[key] = { ...history }
        this.write('power.json', this.histories)
    }
}

type Peer = Parameters<DeviceAcceptor['mqtt']>[2]

// No appliance-to-appliance relaying. Deliver server traffic only to the
// subscriber whose provisioning message was accepted on this connection.
export class PairedBroker extends Broker {
    publish(packet: PublishPacket, client: Client | null) {
        this.emit('publish', packet, client)
        if (client) return
        for (const target of this.clients) {
            const id = (target as Peer).deployMsg?.did
            if (id && packet.topic === 'lime/devices/' + id) target.try_publish(packet)
        }
    }
}

export class PairedAcceptor extends DeviceAcceptor {
    constructor(
        broker: Broker,
        private readonly paired: PairedLaundry,
    ) {
        super(broker)
        if (paired.observeWasher) this.on('newDevice', paired.observeWasher)
    }
    mqtt(topic: string, payload: ClipRxMessage, client: Peer) {
        if (payload.cmd === 'preDeploy' || payload.cmd === 'deploy') {
            if (!this.paired.accepts(client.remoteAddress, payload as ClipDeployMessage)) return client.destroy()
        } else if (!client.deployMsg) return
        super.mqtt(topic, payload, client)
    }
}
