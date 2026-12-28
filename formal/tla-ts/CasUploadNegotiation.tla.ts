import { verifyCasUploadBlob } from "../../src/state-machines.ts";

let diskChanged = false;
let checkedDigest: "none" | "v1" = "none";
let missingUploaded = false;
let uploadedDigest: "none" | "v1" | "v2" = "none";
let published = false;

export function checkBlobs() {
  if (published) return;
  checkedDigest = "v1";
}

export function mutateDiskMidPublish() {
  if (published) return;
  diskChanged = true;
}

export function uploadMissingBlob() {
  if (checkedDigest !== "v1" || published || missingUploaded) return;
  const readDigest = diskChanged ? "v2" : "v1";
  const readSize = diskChanged ? 12 : 10;
  if (!verifyCasUploadBlob(checkedDigest, 10, readDigest, readSize)) return;
  missingUploaded = true;
  uploadedDigest = readDigest;
}

export function publishManifest() {
  if (checkedDigest !== "v1" || !missingUploaded) return;
  published = true;
}

export const neverPublishesWithoutVerifiedUpload = (): boolean =>
  !published || (missingUploaded && uploadedDigest === checkedDigest);
