/**
 * Centralized feature flags shared across Electron main & renderer processes.
 *
 * When `ASSISTANT_CLIENT_ENABLED` is `false`, customer-facing Assistant AI assistant
 * entry points, embedded `/assistant` WebView navigation, voice peripheral UI,
 * and global Spacebar Push-to-Talk bindings are soft-hidden while preserving
 * all underlying implementation modules for future reactivation.
 */
export const ASSISTANT_CLIENT_ENABLED = false
