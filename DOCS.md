# Rethink Laundry for Home Assistant OS

The LG F4X7011TBB washer (`VCEWL2QEUK`) and RHX7010TBB dryer (`SDH_X7_7008`) are mostly working. Both support local MQTT status, remaining time, power, cycle alerts, 23 selectable programmes and one read-only maintenance cycle.

## Installation and updates

Add `https://github.com/empressmarissa/rethink` under **Settings → Apps → Install app → Repositories**. Install **Rethink Laundry** for an existing pair. The app requires its own copy of the trusted CA, verified profiles and last reported state. For new pairings use standard Rethink.

Set **Allowed clients** to the two reserved IPv4 addresses, washer first. Keep `rethink.lan` and host ports 443 and 18884. Leave the MQTT fields blank for Supervisor discovery. Stop any previous server before starting this one. Check both connections and enable **Start on boot**. Use **Update** with a backup for future versions.

## Controls

1. Check **Remote start verification**. If needed, use **Check remote start** three times on the same programme while the machine is idle, empty and closed. Set Remote Start on the panel to off, on and off respectively. Wait for a new report before each check.
2. Enable Remote Start on the panel. Select **Target course** and options, then **Apply settings**. **Automatic** leaves the choice to the appliance. Check the reported settings and panel before pressing **Start**. Use the panel for maintenance.
3. **Quiet** means the module is connected without a current report. Last reported power is historical. Check the appliance before retrying a command. Limit MQTT command permissions to trusted clients.

The washer can report Off with its Remote Start lamp lit. After Power on, its first standby report may briefly show the old Remote Start state. Both models now require another standby report at least two seconds later. Rethink requests one if needed. During this check Remote Start is unknown and Start and Apply settings are unavailable. Confirm the programme and options before starting. The dryer wake sequence has been tested with simulated reports only.

Washer options include temperature, spin, soil, rinse, Steam, TurboWash and Pre Wash. Dryer options include dry mode, level, Damp Alert, Anti Crease and timed duration. All dial and Cycle List Edit programmes were checked in standby. The washer completed a scheduled Cotton wash after waking. Washer Pause and Resume, the native Delay End option and some option combinations still need physical testing.

The HAOS app enables these controls by default. In standard Rethink set `RETHINK_X7_CONTROLS=1` for controls and `RETHINK_X7_EXTENDED=1` for option writes.
