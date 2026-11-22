// The Android bridge accepts 64 KiB of decoded input per call and 96 KiB of
// response JSON. Four base64 files totaling 64 KiB fit inside that response.
export const maximumFolderCaptureBytes = 65_536;
export const maximumFolderTotalBytes = 65_536;
