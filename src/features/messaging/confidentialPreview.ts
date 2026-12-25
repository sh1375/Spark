// A confidential message is never copied into sidebar/notification previews.
// The recipient still sees full content in their authorized chat.
export const CONFIDENTIAL_MESSAGE_PREVIEW = 'پیام محرمانه';
export function safeMessagePreview(messageType: string, preview: string): string {
  return messageType === 'confidential' ? CONFIDENTIAL_MESSAGE_PREVIEW : preview;
}
