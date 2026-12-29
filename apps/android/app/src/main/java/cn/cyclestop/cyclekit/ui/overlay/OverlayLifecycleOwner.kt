package cn.cyclestop.cyclekit.ui.overlay

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner

/**
 * Pure lifecycle state tracker for `OverlayLifecycleOwner` so transition guards can be
 * verified deterministically in pure JVM unit tests (without Robolectric main-thread checks).
 */
enum class OverlayHostPhase {
    INITIALIZED,
    CREATED,
    RESUMED,
    DESTROYED
}

class OverlayLifecycleStateMachine {
    var phase: OverlayHostPhase = OverlayHostPhase.INITIALIZED
        private set

    fun markCreated(): Boolean {
        if (phase != OverlayHostPhase.INITIALIZED) return false
        phase = OverlayHostPhase.CREATED
        return true
    }

    fun markResumed(): Boolean {
        if (phase == OverlayHostPhase.DESTROYED || phase == OverlayHostPhase.RESUMED) return false
        if (phase == OverlayHostPhase.INITIALIZED) {
            phase = OverlayHostPhase.CREATED
        }
        phase = OverlayHostPhase.RESUMED
        return true
    }

    fun markDestroyed(): Boolean {
        if (phase == OverlayHostPhase.DESTROYED) return false
        phase = OverlayHostPhase.DESTROYED
        return true
    }
}

/**
 * Standalone [LifecycleOwner] + [SavedStateRegistryOwner] for hosting a Jetpack Compose
 * `ComposeView` inside `RideForegroundService`'s `WindowManager` overlay without ever holding
 * an Activity or Activity ViewModel reference.
 *
 * Lifecycle contract:
 * 1. Call [onCreateBeforeAttach] before `windowManager.addView(...)`.
 * 2. Call [onResumeAfterAttach] immediately after `windowManager.addView(...)` so
 *    `WindowRecomposer` enters `RESUMED` and drives 60Hz recomposition frames.
 * 3. Call [onDestroyAfterDetach] immediately after `windowManager.removeViewImmediate(...)`
 *    so all Compose coroutines, frame clocks, and surfaces are cleanly torn down.
 */
class OverlayLifecycleOwner : LifecycleOwner, SavedStateRegistryOwner {

    private val lifecycleRegistry = LifecycleRegistry(this)
    private val savedStateController = SavedStateRegistryController.create(this)
    private val stateMachine = OverlayLifecycleStateMachine()

    override val lifecycle: Lifecycle
        get() = lifecycleRegistry

    override val savedStateRegistry: SavedStateRegistry
        get() = savedStateController.savedStateRegistry

    val currentPhase: OverlayHostPhase
        get() = stateMachine.phase

    fun onCreateBeforeAttach() {
        if (!stateMachine.markCreated()) return
        savedStateController.performAttach()
        savedStateController.performRestore(null)
        lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_CREATE)
    }

    fun onResumeAfterAttach() {
        val wasInit = stateMachine.phase == OverlayHostPhase.INITIALIZED
        if (!stateMachine.markResumed()) return
        if (wasInit) {
            savedStateController.performAttach()
            savedStateController.performRestore(null)
            lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_CREATE)
        }
        lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_START)
        lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME)
    }

    fun onDestroyAfterDetach() {
        val previous = stateMachine.phase
        if (!stateMachine.markDestroyed()) return
        if (previous == OverlayHostPhase.RESUMED) {
            lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE)
            lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_STOP)
            lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_DESTROY)
        } else if (previous == OverlayHostPhase.CREATED) {
            lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_DESTROY)
        }
    }
}
