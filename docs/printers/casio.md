# Casio label printers (KL-P1000, KP-C10, KP-C50)

What is particular to Casio. The general USB setup (the Linux udev rule, snap
and Flatpak, the Windows WinUSB driver) is in the README's
[Connecting: per-OS setup](../../README.md#connecting-per-os-setup) and applies
here as it does to every USB printer. Which models work, who says so and who
added them is the README's printer table.

Casio printers print from the browser over WebUSB: Chrome, Edge or another
Chromium browser, and no Casio software.

## Setting up

- **Windows:** switch the printer to WinUSB with Zadig, once, as in the README.
  The Casio device may be listed as "Klsmpad Device" (KL-P1000, USB ID
  **07CF:4001**). Connect it **directly to a USB port on the computer**, not
  through a hub (see Troubleshooting). Casio's own software (FA-B30) cannot
  use the printer while it has WinUSB; Device Manager can roll the driver back.
- **Linux:** the README's udev rule already covers Casio (vendor `07cf`: all
  the models below).
- **KP-C50 is also a mouse.** In Zadig choose its *(Interface 1)* entry, the
  printer, and give WinUSB to that only. Never replace the driver of
  *(Interface 0)*, the mouse. On Linux the mouse keeps working: the browser
  uses interface 1 only.
- **macOS and ChromeOS** need nothing (not yet tried).

## Printing

Pick the printer and the tape that is in it, then Print. The browser asks for
the printer the first time. Try a short, asymmetric label first, such as
`ABC 123`.

- **The printer cannot tell which tape is in it.** The width is set on the
  printer (see the [FA-B30 manual](https://support.casio.com/storage/en/support/download_files/en/005/manuals/FA-B30_Guide_E.pdf));
  choose the same tape in the editor.
- **No darkness setting.** Pegg sends a print density (0 to 4) and Casio's
  software has one (*Print Density*, p.44 of its guide), but the KL-P1000
  ignores it: 0 and 4 print the same. The editor always sends 3.
- **Print height.** At most 7.5 mm across, whatever the tape (FA-B30 manual,
  p.47): about 4 mm on 6 mm tape, 7 mm on 9 mm, 7.5 mm on 12 and 18 mm. That is
  the printer's limit.
- **Length.** KL-P1000: at most 2048 dots (about 260 mm). KP models: always 512
  dots (about 65 mm), shorter labels are padded. The editor warns in red past
  the limit.
- **The test prints** (*Grid*, *Full black*) cover the whole tape, but only the
  printable band comes out, centred. On 18 mm tape the top 5 mm or so is
  outside it, so the grid starts around the 5 mm line. That is expected. Use
  the grid to check placement, and *Across Y* to correct a small shift.

## Troubleshooting

If the browser does not list the printer, or cannot open it:

- **Windows: "The Windows printer driver owns this printer".** The driver is
  not WinUSB yet (it may still be libusb-win32 or Casio's own). Use Zadig.
- **Code 10, "Unknown USB Device (Device Descriptor Request Failed)",** or the
  device showing as `0000:0002` in Zadig. Seen behind a USB 2.0 hub. Plug it
  straight into the computer; if it still happens, replug or try another port
  until it is listed with its own ID.
- Switch the printer off and on, and close anything else that could use it.
- A message naming another Casio means the wrong model was chosen: pick the
  one it names.

If a print fails, check the printer before trying again. Nothing is retried.
While it feeds and cuts, the printer can stay silent for a few seconds; the
editor waits. If it still gives up (a timeout, or an error on the next label),
the printer is stuck mid-job: unplug and replug the USB cable (or switch it off
and on) and print again.

## Models

From [Pegg](https://github.com/ec1oud/pegg) and Casio's FA-B30 software
(version 1.04: its drivers and printer table), which agree on every printer
Pegg knows. Status and who reports it are in the README table.

| Model | USB ID | Product type | In the editor |
|---|---|---|---|
| KL-P1000 | 07CF:4001 | 01 26 | listed |
| MP-1000 | 07CF:4001 | 01 26 | as the KL-P1000 (the same to Casio's software) |
| KP-C10 | 07CF:4003 | 01 28 | listed, own job (below) |
| KP-C50 | 07CF:4002, interface 1 | 01 27 | listed, own job (below) |
| KL-E11 | unknown | 01 26 (Pegg) | not listed: Japan only, not in FA-B30 |
| KL-E20 | 07CF:4008 | another protocol | no |
| EL-5000W, EL-700 | 07CF:4005, 4006 | another protocol | no |
| KL-A50E, KL-S30, KLD-300, CW-L300 | 07CF:4101, 4102, 4106, 4107 | another protocol | no |

The last three rows use other FA-B30 drivers that Pegg does not cover, so there
is nothing to port them from.

**KP-C10 and KP-C50** take Pegg's other job: always 512 rows, no ESC F and no
feed at the end, sent byte for byte as Pegg 0.23 does (checked by running
Pegg's code against a scripted printer). One roll, 13 mm wide, 8 mm printable
(the whole 64-dot head). Not yet tried on a printer: whether the label comes
out the right way round, and where it sits on the roll.

Adding another Casio printer, and how a print job works, are in
[MAINTAINING.md](../MAINTAINING.md) (section 5) and at the top of
[`src/printers/casio-pegg.js`](../../src/printers/casio-pegg.js).
Pegg's licence notice is in [`PEGG-NOTICE.txt`](../PEGG-NOTICE.txt).
