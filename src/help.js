// SPDX-License-Identifier: GPL-3.0-or-later
// Printer connection help, shown in a dialog. Content is per OS; when it is
// opened from a failed connection it highlights the step for that failure
// and fills in the printer's own USB IDs.

const KNOWN_DEVICES = [
  { name: 'DYMO LabelWriter', vendorId: 0x0922 },
  { name: 'Brother PT-P710BT', vendorId: 0x04f9, productId: 0x20af },
  { name: 'Casio', vendorId: 0x07cf },
  { name: 'Xprinter', vendorId: 0x2d37, releaseUsblp: true },
];

export function detectPlatform() {
  const p = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
  if (p.includes('win')) return 'windows';
  if (p.includes('mac')) return 'mac';
  if (p.includes('android')) return 'android';
  if (p.includes('chrome os') || p.includes('cros')) return 'chromeos';
  if (p.includes('linux')) return 'linux';
  return 'linux';
}

const hex4 = (n) => n.toString(16).padStart(4, '0');

// Takes a vendor's printers back from the kernel's printer driver (usblp)
// each time it picks one up, so that nobody has to unload it by hand. They
// then have no /dev/usb/lp*.
export const releaseRule = (vendorId) => `ACTION=="bind", SUBSYSTEM=="usb", DRIVER=="usblp", ATTRS{idVendor}=="${hex4(vendorId)}", `
  + `RUN+="/bin/sh -c 'echo %k > /sys/bus/usb/drivers/usblp/unbind'"`;
const releases = (device) => KNOWN_DEVICES.some((k) => k.releaseUsblp && k.vendorId === device?.vendorId);

export function udevRules(device) {
  const devices = device
    ? [{ vendorId: device.vendorId, productId: device.productId, releaseUsblp: releases(device) }]
    : KNOWN_DEVICES;
  return devices.flatMap((d) => {
    const product = d.productId != null ? `, ATTRS{idProduct}=="${hex4(d.productId)}"` : '';
    const access = `SUBSYSTEM=="usb", ATTRS{idVendor}=="${hex4(d.vendorId)}"${product}, TAG+="uaccess"`;
    return d.releaseUsblp ? [access, releaseRule(d.vendorId)] : [access];
  });
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  e.append(...children.filter((c) => c != null));
  return e;
}

function commandBlock(text) {
  const copy = el('button', { type: 'button', textContent: 'Copy' });
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
    } catch {
      copy.textContent = 'Select the text to copy';
    }
  };
  return el('div', { className: 'commands' }, el('pre', { textContent: text }), copy);
}

function step(title, highlighted, ...body) {
  return el('li', { className: highlighted ? 'step current' : 'step' }, el('strong', { textContent: title }), ...body);
}

const p = (text) => el('p', { textContent: text });

const GUIDES = {
  linux(ctx) {
    const rules = udevRules(ctx.device);
    const install = (lines) => (lines.length === 1
      ? `echo '${lines[0]}' | sudo tee /etc/udev/rules.d/60-label-printer.rules`
      : `sudo tee /etc/udev/rules.d/60-label-printer.rules <<'EOF'\n${lines.join('\n')}\nEOF`);
    const find = ctx.device
      ? `lsusb -d ${hex4(ctx.device.vendorId)}:${hex4(ctx.device.productId)}`
      : `lsusb | grep -E "${KNOWN_DEVICES.map((d) => `${hex4(d.vendorId)}:`).join('|')}"`;
    return [
      el('li', { className: 'why' },
        p('Why this is needed: this editor talks to the printer directly over USB from your browser, which runs as you. Apps like glabels print through CUPS instead, whose USB backend runs as a system user, so they never needed this. Linux gives your desktop user access to scanners and cameras by default, but not to printers.'),
        p('CUPS printing keeps working alongside this; only one of the two can use the printer at a time.')),
      step('1. Allow your user to use the printer', ctx.stage === 'open' || (ctx.stage === 'claim' && releases(ctx.device)),
        p('Linux only lets the browser open USB devices your user has permission for. This udev rule grants it to whoever is logged in at the desktop:'),
        commandBlock(`${install(rules)}\nsudo udevadm control --reload-rules && sudo udevadm trigger`),
        releases(ctx.device) ? p('The second rule keeps the kernel\'s printer driver (usblp) off this printer, so step 4 is not needed. Programs that print to /dev/usb/lp0 then no longer see it; CUPS with a usb:// address does.') : null,
        p('Fixes: "Failed to execute \'open\' on \'USBDevice\': Access denied". To undo, delete the file: sudo rm /etc/udev/rules.d/60-label-printer.rules')),
      step('2. Browser from a snap or Flatpak? Let it use USB too', ctx.stage === 'open',
        p('Ubuntu installs Chromium as a snap, and snaps and Flatpaks are sandboxed away from USB devices even after the '
          + 'rule above. Grant access once (you need both this and the rule):'),
        p(el('strong', { textContent: 'Snap' }), ' (Ubuntu\'s Chromium; check with: snap list chromium):'),
        commandBlock('sudo snap connect chromium:raw-usb'),
        p(el('strong', { textContent: 'Flatpak' }), ' (check with: flatpak list --app; use your browser\'s app ID):'),
        commandBlock('flatpak override --user --device=all com.google.Chrome\nflatpak override --user --device=all org.chromium.Chromium'),
        p('Then quit the browser completely and start it again. If a Flatpak browser still cannot see the printer, a '
          + 'browser installed from your distribution\'s regular packages or Google\'s own package avoids the sandbox.')),
      step('3. Unplug the printer and plug it back in', false,
        p('The new permission applies when the device is reconnected.')),
      step('4. Only if it says the interface can\'t be claimed', ctx.stage === 'claim' && !releases(ctx.device),
        p('Something else has the printer. Find the printer in this tree and read its Driver= value: "usblp" is the kernel printer driver (fix below); "usbfs" means a program has it, usually CUPS mid-job or another label tool, so close it or run sudo systemctl stop cups while you print here.'),
        commandBlock('lsusb -t\nlsmod | grep usblp'),
        p('If "sudo modprobe -r usblp" says the module is in use, CUPS has it open: stop CUPS first (sudo systemctl stop cups), unload usblp, then start CUPS again.'),
        p('Try it out (nothing saved): unload it until the next plug-in or reboot, then unplug and replug the printer and click Try again.'),
        commandBlock('sudo modprobe -r usblp'),
        p('Keep it off: stop it loading for any USB printer. First run lpstat -v: if your CUPS printer uses a usb:// address, CUPS does not need usblp; if it uses /dev/usb/lp0, it does, so stick to the temporary option above.'),
        commandBlock("echo 'blacklist usblp' | sudo tee /etc/modprobe.d/no-usblp.conf\nsudo modprobe -r usblp"),
        p('Undo at any time: delete the file and load the module again (or reboot).'),
        commandBlock('sudo rm /etc/modprobe.d/no-usblp.conf\nsudo modprobe usblp')),
      step('Still "access denied" after the rule and a replug?', false,
        p('Find the printer\'s bus and device numbers, then check whether your user got access to it (replace 001/007 with them):'),
        commandBlock(`${find}\ngetfacl /dev/bus/usb/001/007`),
        p('No "user:yourname:rw-" line: the rule did not apply. Check the ID from lsusb matches the rule, and that you are '
          + 'logged in at the computer itself (uaccess only covers the active local session, not SSH or some remote desktops):'),
        commandBlock('loginctl show-session $XDG_SESSION_ID -p Active -p Seat'),
        p('To rule that out, let any user use the printer instead (replug afterwards):'),
        commandBlock(`${install(rules.map((r) => r.replace('TAG+="uaccess"', 'MODE="0666"')))}\nsudo udevadm control --reload-rules`),
        p('The line is there but the browser is still refused: it is probably a snap or Flatpak (step 2), or needs a full '
          + 'restart.')),
    ];
  },
  windows(ctx) {
    return [
      step('Why it fails', ctx.stage != null,
        p('Windows attaches its own printer driver to the printer, and a USB device can only have one owner, so the browser is refused.')),
      step('Option A: Bluetooth (Brother PT-P710BT only)', false,
        p('Pair the printer in Windows Settings → Bluetooth, then use "Connect Bluetooth / serial" here. No driver changes needed.')),
      step('Option B: switch the printer to WinUSB with Zadig', false,
        el('ol', {},
          el('li', {}, 'Download Zadig from ', el('a', { href: 'https://zadig.akeo.ie/', target: '_blank', rel: 'noopener', textContent: 'zadig.akeo.ie' }), ' and run it.'),
          el('li', { textContent: 'Options → List All Devices, then pick the printer.' }),
          el('li', { textContent: 'Choose WinUSB as the target driver and click Replace Driver.' }),
          el('li', { textContent: 'Unplug and replug the printer, then connect again.' })),
        p('DYMO Connect / P-touch Editor stop seeing the printer until you reinstall their driver (Device Manager → Update driver).')),
    ];
  },
  mac(ctx) {
    return [
      step('Another program has the printer', ctx.stage != null,
        p('macOS lets only one program use the printer at a time. Quit DYMO Connect, the DYMO Web Service (menu bar icon) or P-touch Editor.')),
      step('Unplug the printer and plug it back in', false, p('Then connect again.')),
    ];
  },
  chromeos(ctx) {
    return [
      step('Remove the printer from ChromeOS printing', ctx.stage != null,
        p('If the printer was added under Settings → Printers, ChromeOS holds it. Remove it there, unplug and replug, then connect again.')),
    ];
  },
  android(ctx) {
    return [
      step('Allow USB access', ctx.stage != null,
        p('Unplug and replug the printer, and allow the browser to use it when Android asks.')),
    ];
  },
};

const TABS = [['linux', 'Linux'], ['windows', 'Windows'], ['mac', 'macOS'], ['chromeos', 'ChromeOS'], ['android', 'Android']];

// ctx: { os, stage: 'open' | 'claim' | undefined, device, error, onRetry }
export function openHelp(dialog, ctx) {
  let os = ctx.os ?? detectPlatform();
  const render = () => {
    const tabs = el('div', { className: 'tabs', role: 'tablist' }, ...TABS.map(([id, name]) => {
      const b = el('button', { type: 'button', textContent: name, className: id === os ? 'tab active' : 'tab' });
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(id === os));
      b.onclick = () => { os = id; render(); };
      return b;
    }));
    const close = el('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
    close.onclick = () => dialog.close();
    const actions = el('div', { className: 'row' });
    if (ctx.onRetry) {
      const retry = el('button', { type: 'button', className: 'primary', textContent: 'Try again' });
      retry.onclick = () => { dialog.close(); ctx.onRetry(); };
      actions.append(retry);
    }
    const done = el('button', { type: 'button', textContent: 'Close' });
    done.onclick = () => dialog.close();
    actions.append(done);

    dialog.replaceChildren(
      el('header', {}, el('h2', { textContent: 'Connecting a USB printer' }), close),
      ctx.error ? el('p', { className: 'error-detail', textContent: `Browser said: ${ctx.error}` }) : null,
      tabs,
      el('ol', { className: 'steps' }, ...GUIDES[os](os === (ctx.os ?? detectPlatform()) ? ctx : {})),
      actions,
    );
  };
  render();
  if (!dialog.open) dialog.showModal();
}
