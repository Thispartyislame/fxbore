# Put it on a knob

## play

This pedal has a new block on the left: a **Pot**. "Pot" is short for potentiometer, which is the
real name for a knob on a pedal. Press **Play** in the **Simulator** tab.

## meet-pot

Click the **Pot** block. It reads one of the knobs on the pedal and turns it into a number from
"all the way down" to "all the way up". On its own it does nothing to the sound yet.

## wire-it

On the **Gain** block, find the input called **Amount** (it has a diamond-shaped dot). Drag from the
dot on the right of **Pot** (labelled **Out**) to the **Amount** dot.

The **Settings** panel for Gain now says **Controlled by Pot**: the knob is in charge of the volume now.

## turn-it

In the **Simulator** tab, find **Knob 1** and turn it. All the way up is as loud as before; all the way
down is almost silent. You just made a volume knob.

## done

Any setting with a diamond-shaped dot can be put on a knob this way. A real FXCore pedal has six knobs,
and they work exactly like the ones in the Simulator.
