# Playing your guitar through the simulator

FXCore Studio can take your guitar from an audio interface, run it through the pedal you are designing on the
simulated FXCore chip, and play the result in your headphones. This page shows you how to set it up.

> **Status:** the sound engine for this is finished and tested. The buttons for it (choosing **Live input**,
> the device list, the level meter) are still being added to the editor, so a few names below may change.
> Steps marked **UNVERIFIED** are things we could not check without your hardware: tell us what you see.

## What you need

- Your guitar and a normal guitar cable.
- An audio interface. You have a **PreSonus Revelator IO 24**, which Windows lists as "Revelator IO 24".
- **Headphones**, plugged into the interface. Please use headphones, not speakers: see step 5.

## 1. Plug the guitar in

1. Connect the interface to the computer with its USB cable. Plug it straight into the computer, not into a
   hub, if you can.
2. Plug the guitar cable into the interface's **instrument input**. This is the input made for a guitar
   plugged straight in, often marked **Inst**, **Hi-Z** or with a guitar symbol. A guitar plugged into a plain
   microphone or line input sounds thin and quiet.
   - **UNVERIFIED for the Revelator IO 24:** which of its jacks is the instrument input, whether it is input 1
     or input 2, and whether you have to switch that input to "instrument" in PreSonus's own software
     (Universal Control). Check the label next to the jack or the Revelator's manual, and tell us what you
     find so we can write it here.
3. Turn the guitar's volume knob up.

## 2. Let the app use audio inputs (once)

Computers treat every audio input like a microphone, so FXCore Studio needs "microphone" permission. It never
records or sends anything; it only listens while you play.

**Windows 11**

1. Open **Settings → Privacy & security → Microphone**.
2. Turn on **Microphone access**.
3. Turn on **Let apps access your microphone**.
4. Turn on **Let desktop apps access your microphone**. FXCore Studio is a desktop app, so this is the switch
   that matters. (It doesn't appear in the list of Store apps above it, and that's normal.)

FXCore Studio does not show its own "allow microphone?" question on Windows: it allows its own window and
nothing else. If one of the switches above is off, the app says it is **not allowed to use audio inputs**:
turn the switches on, then try again.

**Mac**

The first time you pick an input, macOS asks **"FXCore Studio would like to access the microphone"**. Click
**Allow**. If you clicked **Don't Allow** by mistake: **System Settings → Privacy & Security → Microphone**,
turn on **FXCore Studio**, then quit and reopen the app. Because test builds aren't signed with a paid
certificate, macOS may ask again after you install a newer test build.

## 3. Set the computer to 48 kHz

The simulator runs at the same speed as the real chip: **48,000 samples a second (48 kHz)**. If Windows runs
the interface at a different rate, it has to convert the sound on the way in and out, which adds delay.

**Windows 11**

1. Open **Settings → System → Sound**.
2. Under **Input**, click the Revelator's input, then set **Format** to a **48000 Hz** option.
3. Under **Output**, click the Revelator's output and set its **Format** to **48000 Hz** too.
4. While you are there, turn **Audio enhancements** off for both, if the option is shown.
5. Under **Output**, choose the **Revelator** as the device to play sound on. The simulator plays through
   whatever Windows uses as its output, so this is how you get the sound into your headphones.

The exact names Windows gives the Revelator's input and output entries are **UNVERIFIED** (they may say
"Line In", "Microphone", "Main", "Stream Mix" or similar). If there are several, start with the one that is
not a "mix" or "loopback": tell us what the list shows.

**Mac:** open **Audio MIDI Setup** (in Applications → Utilities), click the Revelator, and set **Format** to
**48,000 Hz** for input and output. In **System Settings → Sound → Output**, choose the Revelator.

## 4. Pick the input in FXCore Studio

1. Build or open a patch, and press **Play** in the Simulator.
2. Choose **Live input** as the sound source.
3. In the device list, pick the entry with **Revelator** in its name. (The list only shows names after the
   app has been allowed to use audio inputs once; that is why the permission comes first.)
4. Choose **Input 1** or **Input 2**: the one your guitar is plugged into (step 1). The app sends that one
   input to both of the pedal's inputs, like the Sandbox pedal in mono. **Stereo** sends interface input 1
   to the pedal's left input and input 2 to its right input; you only need it for a stereo source.
   If the interface gives the app only one channel, the app uses that channel for both inputs and says so.

## 5. Set the level, then play

1. Put your **headphones** on, plugged into the interface. If you use speakers, the sound can travel back
   into a microphone or pickup and howl (feedback).
2. Play as hard as you ever will and watch the app's **input meter**.
3. Turn the **gain knob for your guitar's input on the interface** until the loudest notes reach about
   **−12 dBFS** on the meter. Leave room: the simulated chip distorts harshly when its input is full.
4. If the meter turns **red** (clipped), turn the interface's gain down. Red can mean the interface itself is
   overloaded, and turning the app's own trim down can't undo that.
5. Use the app's **input trim** (−60 to +24 dB) only for small corrections. The knob on the interface is the
   better place to set the level.
6. If you hear your dry guitar on top of the effect, the interface is also sending its input straight to the
   headphones ("direct monitoring"). Turn that down in the interface's own mixer. **UNVERIFIED:** where
   that control is on the Revelator IO 24 (Universal Control or a knob on the unit).

## How much delay to expect

A hardware pedal adds almost no delay. The simulator has to pass the sound through the computer: from the
interface into the operating system, through the simulated chip, then back out. FXCore Studio is built on a
web engine, which uses the computer's normal (shared) audio path, not the special low-delay drivers (ASIO on
Windows) that music software uses. So **it will never feel as tight as the real pedal.** It is fine for
hearing what your patch does with your own playing. For timing-critical playing, audition the patch on the
pedal itself.

The app shows the delay the computer reports (**input** and **output**, in milliseconds). Some computers
don't report one or both: the app then says "unknown" instead of guessing. Your numbers on the Revelator are
**UNVERIFIED**: tell us what the app shows.

To keep the delay low:

- **Close other audio apps** (music players, video calls, DAWs) while you play.
- Use the **interface's own headphone output**, not the computer's headphone jack.
- **Never use Bluetooth headphones**: they add a large delay of their own.
- Keep **48 kHz everywhere** (step 3).
- Plug the interface **straight into the computer**, not through a hub or dock, if you can.

## If something doesn't work

| What you see                               | What to do                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| "Not allowed to use audio inputs"          | Step 2: turn the privacy switches on (Mac: allow FXCore Studio), then try again.                     |
| "That audio interface was not found"       | Check the USB cable, then pick the device again in the list.                                         |
| "The audio interface could not be started" | Another app is using it, or its driver is stuck. Close other audio apps, or unplug and replug it.    |
| The device list shows no Revelator         | Unplug and replug the interface, then open the list again.                                           |
| The meter moves but you hear nothing       | Step 3, point 5: Windows' (or the Mac's) output must be the Revelator.                               |
| The meter doesn't move                     | Wrong input: try the other of Input 1 / Input 2. Turn the guitar's volume and the interface gain up. |
| Your interface was unplugged while playing | The input goes silent; plug it back in and pick it again.                                            |
| Howling or squealing                       | Use headphones instead of speakers, and turn the volume down.                                        |

## How this was tested

We don't have your interface, so the engine was tested with a simulated audio device in Chromium, the same
engine as Windows' WebView2. A test sound file stood in for the guitar: interface input 1 a 1 kHz tone at
−6 dBFS, input 2 a 440 Hz tone at −20 dBFS. Everything else was the real app: Input → Gain → Output built in
the editor, compiled, assembled and run on the simulated chip.

| Test                           | Input meter (L / R) | Output (left)          |
| ------------------------------ | ------------------- | ---------------------- |
| Input 1, Gain block 0 dB       | −6.00 / −6.00 dBFS  | −6.00 dBFS             |
| Input 2, Gain block 0 dB       | −20.00 / −20.00     | −20.00                 |
| Stereo, Gain block 0 dB        | −6.00 / −20.00      | −6.00                  |
| Input 1, app trim −6 dB        | −12.00 / −12.00     | −12.00                 |
| Input 1, **Gain block −12 dB** | −6.00 / −6.00       | **−18.00** (−12.00 dB) |

Switching to a built-in clip released the input (its track reported "ended"); switching from one input device
to another while playing ended the first device's stream and kept the second one running. The simulated
device reported 10 ms input delay and 42 ms output delay; real hardware will differ. To rerun:
`node packages/audio/scripts/live-input-check.mjs` (instructions at the top of that file).
