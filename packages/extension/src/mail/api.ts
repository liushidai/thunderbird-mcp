/** The subset of Thunderbird's Manifest V2 APIs used by the mail session. */
export interface Folder {
  id?: string;
  accountId?: string;
  name?: string;
  path: string;
  specialUse?: string[];
  isRoot?: boolean;
  isTag?: boolean;
  isUnified?: boolean;
  isVirtual?: boolean;
}

export interface Header {
  id: number;
  folder?: Folder;
  headerMessageId: string;
  external?: boolean;
  headersOnly?: boolean;
  date: Date;
  size: number;
  author: string;
  subject: string;
  recipients: string[];
  read?: boolean;
  tags?: string[];
  flagged: boolean;
}

export interface Query {
  accountId: string;
  folderId: string;
  includeSubFolders: false;
  messagesPerPage: number;
  returnMessageListId: true;
  fullText?: string;
  subject?: string;
  author?: string;
  unread?: boolean;
  fromDate?: Date;
  toDate?: Date;
}

interface Account { id: string; name: string; type: string }
interface TextPart { contentType: string; content: string }
export interface Attachment { name: string; contentType: string; size: number; partName?: string }
export interface Tag { key: string; tag: string; color: string }
export type Update = { read: boolean } | { tags: string[] };
export interface MessagePage { id: string | null; messages: Header[] }
export type DeleteListener = (deleted: MessagePage) => void;
export type MoveListener = (originals: MessagePage, destinations: MessagePage) => void;
export interface MoveEvent {
  addListener(listener: MoveListener): void;
  removeListener(listener: MoveListener): void;
}

export interface MailAPI {
  permissions?: {
    contains(details: { permissions: ("messagesMove" | "messagesUpdate" | "messagesDelete")[] }): Promise<boolean>;
  };
  accounts: {
    list(includeSubFolders: false): Promise<Account[]>;
    get(accountId: string, includeSubFolders: false): Promise<Account | null>;
  };
  folders: {
    query(query: { accountId: string; specialUse?: string[] }): Promise<Folder[]>;
    get(folderId: string, includeSubFolders: false): Promise<Folder>;
    getParentFolders?(folderId: string, includeSubFolders: false): Promise<Folder[]>;
    getFolderCapabilities?(folderId: string): Promise<{ canAddMessages: boolean; canDeleteMessages: boolean }>;
  };
  messages: {
    list?(folderId: string): Promise<MessagePage>;
    query(query: Query): Promise<string>;
    continueList(id: string): Promise<MessagePage>;
    abortList(id: string): Promise<void>;
    get(id: number): Promise<Header>;
    listInlineTextParts(id: number): Promise<TextPart[]>;
    listAttachments(id: number): Promise<Attachment[]>;
    getAttachmentFile?(id: number, partName: string): Promise<File>;
    listTags?(): Promise<Tag[]>;
    update?(id: number, update: Update): Promise<void>;
    move?(ids: number[], destination: string, options: { isUserAction: boolean }): Promise<void>;
    delete?(ids: number[], options: { deletePermanently: true; isUserAction: true }): Promise<void>;
    onDeleted?: {
      addListener(listener: DeleteListener): void;
      removeListener(listener: DeleteListener): void;
    };
    onMoved?: MoveEvent;
    onCopied?: MoveEvent;
  };
  messengerUtilities: {
    convertToPlainText(html: string): Promise<string>;
  };
}
