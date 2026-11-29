import { ConversationMessage } from './conversationMessage.interface';
import { ConversationSettings } from './pendingRequests.interface';

export interface SettingsConversationRef {
  id: number;
  subject: string;
}

/** The slice of the Canvas Conversations API the poller needs (one instance per account). */
export interface ConversationGateway {
  /** All messages, oldest first. */
  listMessages(conversationId: number): Promise<ConversationMessage[]>;
  /** The user's own conversations whose subject contains `marker`, newest first. */
  listSettingsConversations(marker: string): Promise<SettingsConversationRef[]>;
  readSettings(settingsConversationId: number): Promise<ConversationSettings>;
  /** Posts a [CFH:REPLY]; `attachmentIds` = Canvas file ids from uploadAttachment (dataset charts). */
  addReply(conversationId: number, body: string, attachmentIds?: string[]): Promise<void>;
  /** Uploads a file to the user's `conversation attachments` folder; returns its Canvas file id. Absent on fakes. */
  uploadAttachment?(fileName: string, contentType: string, bytes: Buffer): Promise<string>;
  downloadAttachment(fileUrl: string): Promise<Buffer>;
}
