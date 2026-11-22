// Each decoded input frame and output file fits within 64 KiB. Four base64
// files totaling 70 KiB, including padding and JSON keys, fit the 96 KiB reply.
export const maximumFolderCaptureBytes = 65_536;
export const maximumFolderFileBytes = 65_536;
export const maximumFolderTotalBytes = 71_680;
