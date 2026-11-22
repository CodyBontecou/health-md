// Each decoded input frame and output file fits within 64 KiB. Four base64
// files totaling 70 KiB, including padding and JSON keys, fit the 96 KiB reply.
export const maximumFolderCaptureBytes = 65_536;
export const maximumFolderFileBytes = 65_536;
export const maximumFolderTotalBytes = 71_680;

export const compactFolderLimits = { file: maximumFolderFileBytes, total: maximumFolderTotalBytes };
export const framedFolderLimits = { file: 262_144, total: 524_288 };
export type FolderLimits = Readonly<{ file: number; total: number }>;
