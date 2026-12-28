# Rethink Laundry for HAOS

This app serves an already paired LG F4X7011TBB washer and RHX7010TBB dryer. It uses Home Assistant's MQTT service for discovery and controls. See [model support and test coverage](https://github.com/empressmarissa/rethink/blob/master/docs/x7.md).

## Installation

Add `https://github.com/empressmarissa/rethink` under **Settings → Apps → Install app → Repositories**. Install **Rethink Laundry** and leave it stopped until its own private data contains the existing CA, verified device profiles and power history. Home Assistant gives each repository its own app storage. A fresh installation cannot adopt a pair automatically or issue a replacement CA. For new pairings, use the standard Rethink setup.

Set `allowed_clients` to the reserved IPv4 addresses, washer first. Leave the MQTT fields blank for Supervisor discovery. Keep the DNS record for `rethink.lan` and host ports 443 and 18884. Stop any previous server before starting this one. Check that both devices reconnect and show **Verified** before enabling **Start on boot**.

## Controls and updates

Remote Start must be enabled physically for cycle controls. Limit MQTT access to trusted clients. Verify settings on the panel before starting. Use the panel for maintenance cycles. **Quiet** means the module is connected without a current report. Last reported power is historical.

Keep the same repository URL. When a new `config.yaml` version lands on the default branch, refresh the app store and use **Update** with a backup. The app keeps its private data across updates.
