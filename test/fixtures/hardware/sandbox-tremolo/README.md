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
3. Firmware 4.6 reads `output.hex` when its program starts. What the lights do (from `code.py`): the
   **panel LED** (pin GP2) comes on and **stays on** while the test program runs; the colour **status light**
   on the controller board gives two very short blue blinks, then **pulses red** (bright/dim every half
   second). Nothing is written to the chip's flash.
   CircuitPython normally restarts the program when files on its drive change. We haven't checked that this
   pedal does, so if nothing lights up within a few seconds, unplug the pedal and plug it back in.
4. Play guitar. The volume should pulse on and off.
5. **A useful measurement:** count the pulses over 10 seconds. At a 48 kHz sample rate there are **40**. If you
   count a different number, the pedal runs at a different rate, which we need to know. For example, 36–37
   means about 44.1 kHz.
6. To go back to normal: copy `stop/output.hex` (an empty file) over it, then unplug and replug. The firmware
   treats an empty `output.hex` as "nothing to run".

## Don't leave slot files on the drive

Files named `0.hex` … `F.hex` flash the chip's program slots. Firmware 4.6 flashes **every one on the drive each
time it starts** and never deletes them. A slot file left on the drive therefore gets flashed again at every
power-up, which wears out the flash. Flashing shows two very short purple blinks, then solid green for 3 seconds (success) and three blinks of
the panel LED; five quick red blinks mean it failed. After a success, delete the slot file.
FXCore Studio will do this for you.
