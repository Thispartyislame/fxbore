# Sound goes in, sound comes out

## welcome

A guitar pedal is a little box that changes sound on its way from your guitar to your amp.
On the screen in front of you is a pedal that does **nothing yet**. Open the **Simulator** tab at the bottom and press **Play** to hear
a guitar going straight through it.

## meet-input

The block on the left is the **Input**. Think of it as the jack you plug your guitar into.
Everything your pedal does starts here.

## meet-output

The block on the right is the **Output**: the jack that goes to the amp. Whatever reaches this block
is what you hear. A guitar is a single (mono) signal, so we only use the **Left** jacks for now.

## cut-wire

The line between them is a **wire**. Sound travels along wires, left to right.
Click the wire and press **Delete**. Listen: the sound stops, because nothing reaches the Output.

## reconnect

Drag from the little dot on the right of **Input** to the dot on the left of **Output**.
The sound comes back. You just built your first signal path.

## done

That's the whole idea of this app: put blocks between Input and Output, and each block changes the
sound a little. Next lesson, you'll make it louder.
