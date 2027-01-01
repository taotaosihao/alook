package ai.alook.android;

import android.view.Surface;

interface IShizukuCallAudio {
    void destroy() = 16777114;
    /** Joins the call that is going on, or only listens to it. True when it runs in an app and not over the SIM card. */
    boolean open(IBinder owner, boolean simOnly, boolean listen) = 1;
    /** The next piece of the call: the other person on the left, the owner on the right. Null when the sound of the call has ended. */
    @nullable byte[] read() = 2;
    /** Says one piece into the call. False when that is no longer possible. */
    boolean write(in byte[] sound) = 3;
    void close() = 4;
    /** Why the sound ended. */
    @nullable String problem() = 5;
    /** Who gets the owner's voice, and whether the owner hears the AI. Over the SIM card the other person hears the owner anyway. */
    void owner(boolean toOther, boolean toAi, boolean hearsAi) = 6;
    /** Whether the system keeps the owner's microphone silent. */
    boolean microphoneSilenced() = 7;
    /** Whether the app has to play the other person to the owner. */
    boolean playsHere() = 8;
    /** Shows the whole screen on a surface of this app as well, until `close`. Protected windows stay black. */
    void copyScreen(IBinder owner, in Surface surface, int width, int height) = 9;
}
