export const VERIFIED_LAUNCH_REQUIRED_MESSAGE = "⚠️ Only verified X accounts can launch tokens with Pons Bot.";

export function launchAccountRejection(verified?: boolean) {
  return verified === true ? undefined : VERIFIED_LAUNCH_REQUIRED_MESSAGE;
}
