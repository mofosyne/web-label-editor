# Casio label printers (KL-P1000, KP-C10, KP-C50)

The editor prints to the KL-P1000 straight from the browser over WebUSB, like
the other USB printers. It needs Chrome, Edge or another Chromium browser,
and no Casio software.

Tested on one KL-P1000 under Windows 11: over WebUSB on 9 mm tape, and with
the same protocol on 6, 9 and 18 mm tape. Not yet tried: 12 mm tape and other
operating systems.

## Setup

**Windows.** Chrome can only use a USB device whose driver is WinUSB, so the
printer's driver has to be switched once:

1. Close any old Casio software. Connect the printer **directly to a USB port
   on the computer**, not through a hub (see Troubleshooting).
2. Download [Zadig](https://zadig.akeo.ie/), choose Options > List All
   Devices, select only the Casio device (it may be called "Klsmpad Device",
   USB ID **07CF:4001**) and install the **WinUSB** driver. Never replace the
   driver of another device. Device Manager can roll the driver back later.
3. Unplug and replug the printer. Device Manager should list it under
   *Universal Serial Bus devices* with no warning.

The original Casio software (FA-B30) cannot use the printer while it has
WinUSB.

**Linux.** No driver change, but the browser needs permission to the device.
Add a udev rule, for example `/etc/udev/rules.d/60-casio-kl-p1000.rules`:

```
SUBSYSTEM=="usb", ATTRS{idVendor}=="07cf", ATTRS{idProduct}=="4001", MODE="0660", TAG+="uaccess"
```

then run `sudo udevadm control --reload && sudo udevadm trigger` and replug
the printer. Snap and Flatpak browsers may block USB.

**macOS and ChromeOS** need no setup (not yet tried).

## Printing

Pick *Casio KL-P1000* and the tape that is in the printer, then Print. The
browser asks for the printer the first time. Try a short, asymmetric label
first, such as `ABC 123`.

The KL-P1000 cannot tell which tape is in it: the width is set on the printer
(see the [FA-B30 manual](https://support.casio.com/storage/en/support/download_files/en/005/manuals/FA-B30_Guide_E.pdf)).
Choose the same tape in the editor.

There is no darkness setting. Pegg sends a print density (0 to 4), and
Casio's FA-B30 software has one (*Print Density*, p.44 of its guide), but the
KL-P1000 ignores it: 0 and 4 print the same. The editor always sends 3.

## Troubleshooting

If the browser does not list the printer, or cannot open it:

- **Windows: "The Windows printer driver owns this printer".** The driver is
  not WinUSB yet (it may still be libusb-win32 or Casio's own). Install
  WinUSB with Zadig as above.
- **Code 10, "Unknown USB Device (Device Descriptor Request Failed)",** or
  the device showing as `0000:0002` in Zadig. Seen when the printer was
  behind a USB 2.0 hub. Plug it straight into a port on the computer (a
  motherboard port on a desktop). It can still happen there: unplug and
  replug it, or try another port, until it is listed as 07CF:4001.
- Switch the printer off and on, and close anything else that could be using
  it.

If a print fails, check the printer before trying again. Nothing is retried.
While it feeds and cuts, the printer can stay silent for a few seconds; the
editor waits for it. If it still gives up (a timeout, or an error on the next
label), the printer is stuck mid-job: unplug and replug the USB cable (or
switch it off and on) and print again.

## Other Casio printers

Casio's FA-B30 software (version 1.04) names every printer it drives, with its
USB ID, and the reply each gives to the identity query (ESC I). Its drivers
(`klsmpad.inf`, `klsmatt.inf`, `klsmsep.inf`, `cgy043b.inf`) and its printer
table (`config.dll`) agree with [Pegg](https://github.com/ec1oud/pegg) on the
printers Pegg knows:

| Model | USB ID | Product type | In the editor |
|---|---|---|---|
| KL-P1000 | 07CF:4001 | 01 26 | ✅ tested |
| MP-1000 | 07CF:4001 | 01 26 | as the KL-P1000 (the same to Casio's software); not yet tried |
| KP-C10 | 07CF:4003 | 01 28 | 🧪 experimental |
| KP-C50 | 07CF:4002, interface 1 | 01 27 | 🧪 experimental |
| KL-E11 | unknown | 01 26 (Pegg) | not listed: Japan only, not in FA-B30 |
| KL-E20 | 07CF:4008 | another protocol | no |
| EL-5000W, EL-700 | 07CF:4005, 07CF:4006 | another protocol | no |
| KL-A50E, KL-S30, KLD-300, CW-L300 | 07CF:4101, 4102, 4106, 4107 | another protocol | no |

The last three rows use other drivers in FA-B30 (`Kle20.dll`, `El700.dll`,
…) that Pegg does not cover, so there is nothing to port them from.

**KP-C10 and KP-C50.** They take Pegg's other job: always 512 rows (labels of
at most 65 mm, padded), no ESC F and no feed at the end. The editor sends it
byte for byte as Pegg 0.23 does (checked by running Pegg's code against a
scripted printer). FA-B30 has one roll for both: 13 mm wide, 8 mm printable
(the whole 64-dot head). Not yet tried on a printer: whether the label comes
out the right way round, and where it sits on the roll, are still to be seen.

- The **KP-C50 is also a mouse**. On Windows, in Zadig, choose its
  *(Interface 1)* entry, the printer, and give WinUSB to that only. Never
  replace the driver of *(Interface 0)*, the mouse. On Linux the mouse
  keeps working: the browser uses interface 1 only.
- The KP-C10 is set up like the KL-P1000 (07CF:4003).

To report one: print a short label, then the *Grid* test print, and use the
editor's report link (whether it printed, which way round, and where the
grid sits). A KL-P1000 or KP model that stops with a message naming another
Casio was chosen wrongly in the editor: pick the one it names.

**Another Casio printer.** Its USB ID is under Device Manager > the device >
Details > Hardware Ids (`USB\VID_07CF&PID_xxxx`), in Zadig, or `lsusb` on
Linux. If its product type (in the message the editor shows when the wrong
model is chosen) is one of the above, copy that model's entry in
`src/printers/models.js` with the new USB ID and `status: 'experimental'`,
and report it (docs/MAINTAINING.md, section 5).

## Notes

- Labels are at most 2048 dots long (about 260 mm).
- **Print height.** The printer prints at most 7.5 mm across, whatever the
  tape (FA-B30 manual, p.47): about 4 mm on 6 mm tape, 7 mm on 9 mm tape and
  7.5 mm on 12 and 18 mm tape. That is the printer's limit, not the software's.
- **The test prints.** *Grid* and *Full black* (Test prints & position) cover
  the whole tape, but only the printable band comes out, centred on the tape.
  On 18 mm tape the top 5 mm or so is outside it, so the grid there starts
  around the 5 mm line and its first lines are missing. That is expected.
  Use the grid to check placement, and *Across Y* to correct a small shift.

## How it works

`src/printers/casio-pegg.js`. The label bitmap becomes the Pegg raster
(LSB-first, 64 head dots, 8 bytes a row) with the label centred on the head.
The printer answers every command and every block of raster data, so the job
is a conversation, run by the model's `printJob` on the live USB connection
rather than sent as one byte stream. Rows go out in 1024-byte blocks, each
padded to seventeen 64-byte USB transfers; the last block carries the final
flag and its real byte count. Then the editor polls until the label is fed
and cut.

Two WebUSB details matter. A USB transfer in the browser has no timeout and
cannot be cancelled, so when a read gives up while the printer is busy, the
pending transfer is kept for the next read: the late reply arrives on it.
Reads also ask for exactly the bytes expected, since the 8-byte status reply
fills a whole 8-byte packet.

Protocol: [Pegg 0.23](https://github.com/ec1oud/pegg) by Daniel Amkreutz and
Alex Perry (GPL-2.0-or-later; notices in [`PEGG-NOTICE.txt`](PEGG-NOTICE.txt)),
released with Casio's permission. This port is GPL-3.0-or-later.

## Tests

```sh
node --test test/casio-pegg.test.js test/casio.test.js   # scripted printer; none needed
```
