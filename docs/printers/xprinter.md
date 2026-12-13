# Xprinter label printers (XP-420B)

What is particular to the Xprinter XP-420B (203 dpi, prints up to 108 mm
wide). The general USB setup is in the README's
[Connecting: per-OS setup](../../README.md#connecting-per-os-setup). Whether
it is tested, and by whom, is in the README's printer table.

Pick **Xprinter XP-420B** in the Printer panel and enter the size of your
labels there. Nothing else needs setting: the editor sends the whole label
as a ZPL graphic, so any font and alphabet prints, whatever the printer has
built in.

## By USB

**Connect USB** and choose the printer in the browser's list (Chrome, Edge or
another Chromium browser). It is listed as *XP-420B* (USB ID **2d37:83d7**);
the list also has other USB printers, in case yours has another ID.

On Linux, set up the udev rules once (**How to fix…** in the app, the README,
or `install-udev-rules.sh` in the offline download), then unplug the printer
and plug it back in. There are two rules for Xprinter: one lets you use the
printer, the other takes it back from the kernel's printer driver, `usblp`,
which otherwise holds it as soon as it is plugged in. The printer then has no
`/dev/usb/lp0`. To share it by USB with `print-server.py --device
/dev/usb/lp0`, leave the second rule out; printing over the network isn't
affected.

## By Wi-Fi or Ethernet

The printer takes jobs on TCP port 9100. Browsers can't open such
connections, so a small server on your computer (or a Raspberry Pi) passes
them on. It comes with the editor's download (*File → Download for offline
use*). Unpack that, and in its folder run:

```sh
python3 print-server.py --model xprinter-xp-420b --network 192.168.1.50
```

(In a copy of the source repository it is `scripts/print-server.py`.)

Put your printer's address in place of `192.168.1.50`, and open
`http://localhost:8740/`. The printer is already connected there, in any
browser, phones on the same network included (at
`http://<this computer>:8740/`). Add `--bind 127.0.0.1` to keep it to this
computer.

Give the printer a fixed address in your router (a DHCP reservation), or the
server loses it when the address changes.

## If something is off

- **The server says "Printed" but nothing comes out.** The server only knows
  that the printer took the data. Check the labels, the cover and the
  printer's light.
- **The position is off.** Print the Grid test (Test prints & position) and
  adjust.
- **Nothing prints, or text full of `^` comes out.** The printer isn't
  reading ZPL. Xprinter's own driver speaks TSPL to it: try *Other printer*
  with TSPL, 203 dpi and a 108 mm head (over the network, start the server
  with `--model generic` to be able to set these), and
  [report it](https://github.com/mofosyne/web-label-editor/issues/new?template=printer-report.yml).
