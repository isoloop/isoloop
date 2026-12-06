# Hidden-tab check

A page for checking by hand whether a browser slows the bus worker's delivery timer when the page's tab is hidden. [ADR 0028](../../docs/adr/0028-delivery-batching.md), decision 5: if it does, adaptive delivery turns off while the page is hidden. The 2026-12-06 result is under [Results](#results).

The page runs this checkout's packages with the default `KernelConfig.bus.delivery`. A publisher isolate publishes about 100 records a second (one per 10 ms, from a timer in its worker) to a memory topic. A subscriber isolate stamps each arrival with `performance.timeOrigin + performance.now()`. The page works out gaps and delays from those stamps, so a slowed page timer can't skew them.

## Steps

### Same machine (Chrome, Firefox)

1. From a fresh clone: `pnpm install && pnpm build`, then `pnpm hidden-tab`. It builds the page and serves it at `http://localhost:4813/`.
2. Open that URL in one browser at a time.
3. Leave the tab visible for about 10 seconds.
4. Switch to another tab for about 30 seconds, then come back.
5. Read the new row under "While hidden".

### Another machine (Safari on a Mac)

The page needs a secure context. `localhost` is one; plain `http://` on a LAN address isn't, and the page then shows only dots. So serve it over HTTPS:

1. On the machine with the checkout, run `pnpm hidden-tab:https`. It makes a self-signed certificate with `openssl` in `bench/hidden-tab/.tls/` (git-ignored, valid 2 days, with `localhost`, `127.0.0.1` and this machine's LAN addresses), builds the page, serves it on every interface at port 4813, and removes the certificate when it stops. It prints the URLs to open.
2. On the other machine, open `https://<LAN address>:4813/`.
3. Accept the certificate. In Safari: Show Details, then "visit this website", then confirm. Or, in Keychain Access, open the certificate and set Trust to Always Trust.
4. Run steps 3 to 5 above.

Under WSL2 the LAN address belongs to Windows, not to the WSL machine. In a Windows PowerShell run as administrator, forward the port and open it in the firewall (take the WSL address from `hostname -I`):

```powershell
netsh interface portproxy add v4tov4 listenport=4813 listenaddress=0.0.0.0 connectport=4813 connectaddress=<WSL address>
New-NetFirewallRule -DisplayName "hidden-tab" -Direction Inbound -Protocol TCP -LocalPort 4813 -Action Allow
```

The certificate doesn't list the Windows address, so the browser also warns about the name; accept it the same way. When done:

```powershell
netsh interface portproxy delete v4tov4 listenport=4813 listenaddress=0.0.0.0
Remove-NetFirewallRule -DisplayName "hidden-tab"
```

## Reading it

| Column | Meaning |
| --- | --- |
| Published/s while hidden, and before | Records the publisher sent per second. Much lower than before means the publisher's own timer was slowed, not the bus. |
| Longest arrival gap | The longest time between two records arriving. |
| Longest publish to arrival | The longest time from a record's publish to its arrival. |
| Arrived over 100 ms late | How many records took more than 100 ms. |

Gaps and delays under about 100 ms: the bus isn't slowed while hidden. Gaps and delays near 1,000 ms with the publisher still near 100 records a second: the engine throttles the delivery window timer, and the fix would be to turn the window off while hidden. Record the browser name and version from the line under the title with the result.

## Results

By hand on 2026-12-06, on `main` after M10, with the tab hidden for 30 to 50 seconds:

| Browser | Hidden for | Published/s before to hidden | Longest arrival gap | Longest publish to arrival | Arrived over 100 ms late |
| --- | --- | --- | --- | --- | --- |
| Chrome (Windows) | 34.5 s | 100 to 100 | 12 ms | 1 ms | 0 of 3,453 |
| Firefox (Windows) | 33.6 s | 97 to 97 | 18 ms | 3 ms | 0 of 3,244 |
| Safari (macOS) | 50.3 s | 85 to 13 | 145 ms | 52 ms | 0 of 653 |

No browser held bus deliveries back beyond about 50 ms, so adaptive delivery stays on while hidden. Safari slows a background tab's worker timers (the publisher fell to 13 a second). That slows an app's isolates in general, not the bus.

Run it again before a minor release, on the maintainer's word.

## Smoke test

`pnpm hidden-tab:smoke` (Chromium) checks that the page loads, records flow and the log adds a row. Headless Chromium can't hide a page, so the test tells the page it was hidden: it covers the page, not the browser's timers. It isn't part of CI.
