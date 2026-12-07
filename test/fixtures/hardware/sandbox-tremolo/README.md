# Sandbox pedal test: tremolo from RAM

A known-good program made by FXCore Studio's own pipeline (`tremolo.fxc` → `output.hex`). Before it was
committed, the Orchestrator checked it two ways:

- The official FXCoreCmdAsm 2026.1 assembles `tremolo.fxc` to a byte-identical `.hex`.
- The emulator measures exactly **4.00 volume pulses per second**, each dropping to 0.4% of full volume
  (about −49 dB, effectively silent). Left and right outputs are identical.

What it does: it reads input 0 (`in0`, the guitar), switches the volume fully on and off 4 times a second, and
sends the result to both outputs (`out0`, `out1`). The Sandbox example programs use the same jacks.

## Steps

1. Plug the pedal into the computer. It shows up as a USB drive. Firmware 4.6 names it **SANDBOX-FX**; older
   firmware may call it CIRCUITPY or SANDBOX.
2. Copy `output.hex` onto the drive. The name must stay **all lower-case**: firmware 4.6 ignores `OUTPUT.HEX`
   (`code.py` compares the name exactly with `"output.hex"`).
3. Unplug the pedal from the computer and plug it back in. This is usually needed: firmware 4.6 looks for
   `output.hex` only when its program starts (`main()` in `code.py` calls `find_valid_hex_files()` once, before
   its endless loop, and the loop never looks at the drive again). We were told the pedal needs this replug;
   nobody has tried it on this pedal yet. CircuitPython may also restart the program by itself when a file
   changes; if it does, the replug does no harm.
4. When the pedal starts, watch the lights (from `code.py`): the **panel LED** (pin GP2) comes on and **stays
   on** while the test program runs; the colour **status light** on the controller board gives two very short
   blue blinks, then **pulses red** (bright/dim every half second). Nothing is written to the chip's flash.
5. Play guitar. The volume should pulse on and off.
6. **A useful measurement:** count the pulses over 10 seconds. At a 48 kHz sample rate there are **40**. If you
   count a different number, the pedal runs at a different rate, which we need to know. For example, 36–37
   means about 44.1 kHz.
7. To go back to normal: copy `stop/output.hex` (an empty file) over it, then unplug and replug the pedal
   (usually needed, for the same reason as step 3). The firmware treats an empty `output.hex` as "nothing to
   run".

## Don't leave slot files on the drive

Files named `0.hex` … `F.hex` flash the chip's program slots. Firmware 4.6 flashes **every one on the drive each
time it starts** and never deletes them. A slot file left on the drive therefore gets flashed again at every
power-up, which wears out the flash. Flashing shows two very short purple blinks, then solid green for 3 seconds (success) and three blinks of
the panel LED; five quick red blinks mean it failed. A slot file is also only read at start-up, so
copying one on needs the same unplug-and-replug as step 3. After a success, delete the slot file; deleting it
needs no replug. FXCore Studio will do this for you.
