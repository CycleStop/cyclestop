export interface DesktopSessionListItem {
 sessionId:string;source:'cyclekit';status:'active'|'closed'|'expired';executionGuard:'idle'|'running'|'quarantined';
 createdAt:string;lastActiveAt:string;expiresAt:string|null;closedAt:string|null;firstUserInputPreview:string|null;
}
export interface DesktopSessionList {items:DesktopSessionListItem[];nextCursor:string|null;hasMore:boolean}
