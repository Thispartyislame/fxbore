# Trying a test build of FXCore Studio

These are early **test builds** of the FXCore Studio desktop app for Windows and Mac. They are not signed with
a paid certificate yet, so Windows and macOS will warn you the first time you open them. That's expected; the
steps below show you how to get past the warning.

The app has no auto-updater and sends nothing over the internet. To get a newer test build, download it again
and install it over the old one.

## 1. Download the installer

You need to be **signed in to GitHub** to download test builds. GitHub hides the download for visitors who
aren't signed in.

1. Sign in at github.com.
2. Open the **Desktop build** page:
   <https://github.com/Thispartyislame/fxbore/actions/workflows/desktop-build.yml>
3. Click the newest run with a **green tick**.
4. Scroll to the bottom of the page, to **Artifacts**. Click:
   - **FXCore-Studio-windows-x64** for Windows, or
   - **FXCore-Studio-macos-universal** for a Mac (works on both Apple Silicon and Intel Macs).
5. A `.zip` file downloads. Open it (on Windows: right-click it, then **Extract All**).

Downloads are kept for 30 days after each build.

## 2a. Install on Windows (10 or 11)

Inside the zip there are two installers that do the same job. Use the one ending in **`-setup.exe`**
(for example `FXCore Studio_0.0.0_x64-setup.exe`). The `.msi` is a spare.

1. Double-click the `-setup.exe` file.
2. Windows shows a blue box: **"Windows protected your PC"**. Click **More info**, then **Run anyway**.
   (Your browser may also ask whether to keep the download: choose **Keep**.)
3. Click through the installer. It installs for your user account only, so it doesn't ask for an
   administrator password.
4. Start **FXCore Studio** from the Start menu.

The app uses Microsoft Edge WebView2 to draw its window. Windows 11 already has it. If it's ever missing, the
installer downloads it for you.

To uninstall: **Settings → Apps → Installed apps → FXCore Studio → Uninstall**.

## 2b. Install on a Mac

1. Double-click the `.dmg` file from the zip (for example `FXCore Studio_0.0.0_universal.dmg`). A window opens.
2. Drag **FXCore Studio** onto the **Applications** folder in that window.
3. Open your **Applications** folder and double-click **FXCore Studio**.
4. macOS refuses the first time, with a message like _"Apple could not verify FXCore Studio is free of
   malware"_ or _"FXCore Studio can't be opened because it is from an unidentified developer"_. Click
   **Done** (or **OK**), **not** Move to Trash. Then:
   - **macOS 15 (Sequoia) or newer:** open **System Settings → Privacy & Security**. Scroll down to
     **Security**. You'll see _"FXCore Studio was blocked…"_. Click **Open Anyway**, type your Mac password,
     then click **Open Anyway** once more.
   - **macOS 14 (Sonoma) or older:** in Applications, **right-click** (or Control-click) FXCore Studio, choose
     **Open**, then click **Open** in the box that appears. If there's no Open button, use the System
     Settings way above.
5. From then on it opens normally with a double-click. After installing a **newer** test build, you may need
   to do step 4 once more.

**If macOS says the app "is damaged and can't be opened"**: that's the same block, worded differently. Open
the **Terminal** app and paste this line, then press Return:

```
xattr -dr com.apple.quarantine "/Applications/FXCore Studio.app"
```

Then open the app again.

The first time the app looks at your pedal, macOS may ask whether **FXCore Studio may access files on a
removable volume**. Click **Allow**: that's how the app puts programs on the pedal.

To uninstall: drag **FXCore Studio** from Applications to the Bin.

## 3. Hear the tremolo on your Sandbox pedal

This is the same test as the `output.hex` you copied by hand, but now the app does the copying.

1. Open FXCore Studio. On the welcome screen, pick either answer.
2. Click **Lessons** at the top, then **Wobble the volume**. A small pedal appears on the canvas:
   **Input → Tremolo → Output**. Its tremolo is set to **Speed 5 Hz** (5 pulses per second) and
   **Depth 60%**. That's a little faster than the hand-copied test (4 per second), so you can tell they're
   different programs.
   - Optional: click **Simulator** in the bottom panel, then **Play**, to hear it on the computer first.
3. Plug the pedal into the computer with its USB-C cable. Wait until it shows up as a drive called
   **SANDBOX-FX** (in File Explorer on Windows, in Finder or on the desktop on a Mac).
4. In the bottom panel, click the **Real pedal** tab.
5. Click **Look for pedals**. The box above it should show **Sandbox pedal (SANDBOX-FX)**.
6. Click **▶ Audition on pedal**. The app copies the program onto the pedal as `output.hex`. Your saved
   programs in the pedal's slots are **not** changed.
7. **Unplug the pedal from the computer and plug it back in.** Just like when you copied the file by hand, the
   pedal reads its program files when it starts up.
8. The light may flash blue for a moment, then pulses red while the program plays. Play your guitar through
   the pedal (or power it from 9 V as usual) and listen for the volume pulsing about 5 times a second.

Try changing it: click the **Tremolo** block, move **Speed** or **Depth** in the panel on the right, then do
steps 6 and 7 again.

If the app says it can't find the pedal after you replugged it, wait until the SANDBOX-FX drive is back, then
click **Look for pedals** again.

## 4. Stop the test program

1. With the pedal plugged into the computer, open the **Real pedal** tab.
2. Click **■ Stop audition**. The app empties `output.hex` on the pedal.
3. Unplug the pedal and plug it back in. The red light stays off and the pedal plays its saved programs again.

You can also do this by hand, as before: replace `output.hex` on the SANDBOX-FX drive with an empty file.

**Flash to slot** (on the right of the Real pedal tab) saves a program into one of the pedal's slots for good.
It asks first, and afterwards asks whether the pedal's light turned solid green. Please try **Audition**
first; Flash hasn't been tried on a real pedal yet.

## 5. What to tell us

- Did the app find the pedal (step 5)?
- After Audition and the replug, did the light pulse red, and did you hear the tremolo at about 5 pulses a
  second?
- Did Stop bring back your saved programs?
- Anything confusing, and any message the app showed (a photo or screenshot is perfect).
- Which computer: Windows 11, or the Mac (and its macOS version: Apple menu → About This Mac).
