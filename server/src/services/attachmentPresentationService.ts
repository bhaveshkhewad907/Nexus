import type { IAttachment } from "../models/attachmentModel";

export interface SafeAttachment {
  _id: string;
  fileName: string;
  contentType: string;
  size: number;
  state: string;
}

export const presentAttachment = (attachment: IAttachment): SafeAttachment => ({
  _id: attachment._id.toString(),
  fileName: attachment.originalName,
  contentType: attachment.verifiedContentType ?? attachment.declaredContentType,
  size: attachment.verifiedSize ?? attachment.declaredSize,
  state: attachment.state,
});
