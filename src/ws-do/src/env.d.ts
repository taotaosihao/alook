interface Env {
  DB: D1Database
  WS_DO: DurableObjectNamespace
  RATE_LIMIT_DO: DurableObjectNamespace
  OWNER_SCHEDULE_DO: DurableObjectNamespace
  CALL_DO: DurableObjectNamespace
  ALOOK_INTERNAL_TOKEN?: string
  CALL_QUICK_BASE_URL?: string
  CALL_QUICK_API_KEY?: string
  CALL_QUICK_MODEL?: string
  CALL_QUICK_OPTIONS?: string
  CALL_EARS_API_KEY?: string
  CALL_EARS_URL?: string
  CALL_EARS_MODEL?: string
  CALL_VOICE_API_KEY?: string
  CALL_VOICE_ID?: string
  CALL_VOICE_URL?: string
  CALL_VOICE_MODEL?: string
  CALL_LIVE_MODELBEST_API_KEY?: string
  CALL_LIVE_API_KEY?: string
  CALL_LIVE_URL?: string
  CALL_LIVE_MODEL?: string
  CALL_LIVE_VOICE?: string
  INSTABOX_API_KEY?: string
  INSTABOX_API_URL?: string
}
