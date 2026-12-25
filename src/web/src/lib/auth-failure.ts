import { translateBase, type BaseMessageKey } from "@/lib/i18n/base"
import { baseEn } from "@/lib/i18n/messages/areas/base.en"

const reasons: Record<string, string> = {
  PROVIDER_NOT_FOUND: "Provider not found",
  ID_TOKEN_NOT_SUPPORTED: "ID token not supported",
  INVALID_TOKEN: "Invalid token",
  FAILED_TO_GET_USER_INFO: "Failed to get user info",
  USER_EMAIL_NOT_FOUND: "User email not found",
  EMAIL_NOT_VERIFIED: "Email not verified",
  INVALID_EMAIL: "Invalid email",
  INVALID_EMAIL_DOMAIN: "Invalid email domain",
  DISPOSABLE_EMAIL_NOT_ALLOWED: "Disposable email not allowed",
  ACCOUNT_DELETED: "Account deleted",
  INVALID_EMAIL_OR_PASSWORD: "Invalid email or password",
  INVALID_OTP: "Invalid OTP",
  OTP_EXPIRED: "OTP expired",
  TOO_MANY_ATTEMPTS: "Too many attempts",
  USER_NOT_FOUND: "User not found",
  FAILED_TO_CREATE_USER: "Failed to create user",
  FAILED_TO_CREATE_SESSION: "Failed to create session",
  FAILED_TO_CREATE_VERIFICATION: "Unable to create verification",
  INVALID_ORIGIN: "Invalid origin",
  MISSING_OR_NULL_ORIGIN: "Missing or null Origin",
  INVALID_CALLBACK_URL: "Invalid callback URL",
  INVALID_REDIRECT_URL: "Invalid redirect URL",
  INVALID_ERROR_CALLBACK_URL: "Invalid error callback URL",
  INVALID_NEW_USER_CALLBACK_URL: "Invalid new user callback URL",
  CALLBACK_URL_REQUIRED: "Callback URL is required",
  VALIDATION_ERROR: "Validation error",
  RATE_LIMIT_EXCEEDED: "Too many requests",
  INTERNAL_SERVER_ERROR: "Internal server error",
  ACCESS_DENIED: "Access denied",
  STATE_MISMATCH: "State mismatch",
  NO_CODE: "Missing authorization code",
  INVALID_CODE: "Invalid authorization code",
  ACCOUNT_NOT_LINKED: "Account not linked",
  SIGNUP_DISABLED: "Sign-up disabled",
}

const callbackCodeAliases: Record<string, string> = {
  access_denied: "ACCESS_DENIED",
  user_cancelled_authorize: "ACCESS_DENIED",
  state_mismatch: "STATE_MISMATCH",
  state_not_found: "STATE_MISMATCH",
  state_invalid: "STATE_MISMATCH",
  please_restart_the_process: "STATE_MISMATCH",
  no_code: "NO_CODE",
  invalid_code: "INVALID_CODE",
  oauth_provider_not_found: "PROVIDER_NOT_FOUND",
  unable_to_get_user_info: "FAILED_TO_GET_USER_INFO",
  email_not_found: "USER_EMAIL_NOT_FOUND",
  email_not_verified: "EMAIL_NOT_VERIFIED",
  disposable_email_not_allowed: "DISPOSABLE_EMAIL_NOT_ALLOWED",
  invalid_email_domain: "INVALID_EMAIL_DOMAIN",
  account_deleted: "ACCOUNT_DELETED",
  account_not_linked: "ACCOUNT_NOT_LINKED",
  unable_to_link_account: "ACCOUNT_NOT_LINKED",
  account_already_linked_to_different_user: "ACCOUNT_NOT_LINKED",
  email_does_not_match: "ACCOUNT_NOT_LINKED",
  signup_disabled: "SIGNUP_DISABLED",
  unable_to_create_user: "FAILED_TO_CREATE_USER",
  unable_to_create_session: "FAILED_TO_CREATE_SESSION",
  no_callback_url: "CALLBACK_URL_REQUIRED",
  internal_server_error: "INTERNAL_SERVER_ERROR",
}

const callbackMessages: Record<string, BaseMessageKey> = {
  ACCESS_DENIED: "app.auth.oauth.accessDenied",
  STATE_MISMATCH: "app.auth.oauth.stateMismatch",
  USER_EMAIL_NOT_FOUND: "app.auth.oauth.userEmailNotFound",
  EMAIL_NOT_VERIFIED: "app.auth.oauth.emailNotVerified",
  ACCOUNT_NOT_LINKED: "app.auth.oauth.accountNotLinked",
  SIGNUP_DISABLED: "app.auth.oauth.signupDisabled",
  DISPOSABLE_EMAIL_NOT_ALLOWED: "app.auth.oauth.disposableEmailNotAllowed",
  INVALID_EMAIL_DOMAIN: "app.auth.oauth.invalidEmailDomain",
  ACCOUNT_DELETED: "app.auth.oauth.accountDeleted",
}

export function oauthCallbackErrorMessage(errorCode: string): string {
  return Object.hasOwn(callbackMessages, errorCode)
    ? translateBase(callbackMessages[errorCode])
    : translateBase("app.auth.oauth.generic")
}

/** Auth errors the server words the same way every time; anything else stays as sent. */
const SERVER_MESSAGE_KEYS = new Map<string, BaseMessageKey>(([
  "app.auth.server.invalidOtp",
  "app.auth.server.otpExpired",
  "app.auth.server.tooManyAttempts",
  "app.auth.invalidLogin",
  "app.auth.oauth.accountDeleted",
  "app.auth.server.disposableEmail",
  "app.auth.server.emailDomain",
  "app.auth.server.invalidEmail",
  "app.auth.server.checkRequired",
  "app.auth.server.checkFailed",
] as const).map((key) => [baseEn[key], key]))

export function localizeAuthServerMessage(message: string): string {
  const key = SERVER_MESSAGE_KEYS.get(message)
  return key ? translateBase(key) : message
}

export function authFailureParams(error: unknown): Record<string, string> {
  const input = error && typeof error === "object" ? error as Record<string, unknown> : {}
  const status = typeof input.status === "number" && Number.isInteger(input.status) && input.status >= 100 && input.status <= 599 ? input.status : undefined
  const rawCode = typeof input.code === "string" ? input.code.trim() : undefined
  const lowerCode = rawCode?.toLowerCase()
  const code = rawCode && Object.hasOwn(reasons, rawCode)
    ? rawCode
    : lowerCode && Object.hasOwn(callbackCodeAliases, lowerCode)
      ? callbackCodeAliases[lowerCode]
      : undefined
  const network = input.name === "TypeError" && ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."].includes(String(input.message))
  const errorCode = code ?? (status === 429 ? "RATE_LIMIT_EXCEEDED" : network ? "NETWORK_ERROR" : status ? "HTTP_ERROR" : "UNKNOWN_ERROR")
  return {
    error_code: errorCode,
    error_reason: reasons[errorCode] ?? (network ? "Network request failed" : status ? `HTTP ${status}` : "No recognized error detail returned"),
    ...(status ? { http_status: String(status) } : {}),
  }
}
