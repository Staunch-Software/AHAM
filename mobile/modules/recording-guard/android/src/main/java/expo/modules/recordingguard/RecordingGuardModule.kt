package expo.modules.recordingguard

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val TICK_MS = 250L
private const val MAX_WATCH_MS = 11 * 60 * 1000L // a little over the longest recording

/**
 * What a recording needs while the screen is off: a clock (JavaScript timers stop in the background, native events
 * still arrive) and an alarm (on the alarm volume, so a silent ringer does not hide it, plus vibration).
 */
class RecordingGuardModule : Module() {
  private val handler = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var tone: ToneGenerator? = null

  private val tick = object : Runnable {
    override fun run() {
      sendEvent("onTick", emptyMap<String, Any>())
      handler.postDelayed(this, TICK_MS)
    }
  }

  private val context: Context?
    get() = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("RecordingGuard")
    Events("onTick")

    Function("start") {
      stopWatching()
      val power = context?.getSystemService(Context.POWER_SERVICE) as? PowerManager
      wakeLock = power?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sankalp:recording")?.apply { acquire(MAX_WATCH_MS) }
      handler.postDelayed(tick, TICK_MS)
    }

    Function("stop") { stopWatching() }

    Function("alarm") { urgent: Boolean -> alarm(urgent) }

    Function("power") { power() }

    OnDestroy {
      stopWatching()
      tone?.release()
      tone = null
    }
  }

  /** Battery percent, whether charging, Battery saver, and whether Android may stop the app to save battery. */
  private fun power(): Map<String, Any?> {
    val ctx = context ?: return emptyMap()
    val battery = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    val power = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
    return mapOf(
      "battery" to if (level >= 0 && scale > 0) level * 100 / scale else null,
      "charging" to ((battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0),
      "saver" to (power?.isPowerSaveMode == true),
      "unrestricted" to (power?.isIgnoringBatteryOptimizations(ctx.packageName) != false),
    )
  }

  private fun stopWatching() {
    handler.removeCallbacks(tick)
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
  }

  @Suppress("DEPRECATION")
  private fun alarm(urgent: Boolean) {
    val ctx = context ?: return
    val audio = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    // during a phone call only vibrate, so the tone is not played into the call
    val inCall = audio?.mode == AudioManager.MODE_IN_CALL || audio?.mode == AudioManager.MODE_IN_COMMUNICATION
    if (!inCall) {
      try {
        val player = tone ?: ToneGenerator(AudioManager.STREAM_ALARM, ToneGenerator.MAX_VOLUME).also { tone = it }
        player.startTone(if (urgent) ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD else ToneGenerator.TONE_PROP_BEEP2, if (urgent) 1200 else 400)
      } catch (_: RuntimeException) {
        tone = null // no tone on this phone: the vibration still warns
      }
    }
    val vibrator = ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
    val pattern = if (urgent) longArrayOf(0, 500, 200, 500, 200, 500) else longArrayOf(0, 250, 150, 250)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
    } else {
      vibrator.vibrate(pattern, -1)
    }
  }
}
