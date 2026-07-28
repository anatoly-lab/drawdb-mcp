import { dbToTypes } from "../data/datatypes";

import { tableFieldHeight, tableHeaderHeight, tableColorStripHeight } from "../data/constants";

// `strHasQuotes` / `isKeyword` / `isFunction` MOVED to @drawdb-mcp/diagram-core
// (chunk 3) with the datatype validators and SQL codecs that use them. Kept
// re-exported here for the GUI's own callers (issues.js, ...).
export { strHasQuotes, isKeyword, isFunction } from "@drawdb-mcp/diagram-core";

export function dataURItoBlob(dataUrl) {
  const byteString = atob(dataUrl.split(",")[1]);
  const mimeString = dataUrl.split(",")[0].split(":")[1].split(";")[0];
  const arrayBuffer = new ArrayBuffer(byteString.length);
  const intArray = new Uint8Array(arrayBuffer);

  for (let i = 0; i < byteString.length; i++) {
    intArray[i] = byteString.charCodeAt(i);
  }

  return new Blob([intArray], { type: mimeString });
}

export function arrayIsEqual(arr1, arr2) {
  return JSON.stringify(arr1) === JSON.stringify(arr2);
}

export function areFieldsCompatible(db, field1Type, field2Type) {
  const same = field1Type === field2Type;
  const isCompatible =
    dbToTypes[db][field1Type].compatibleWith &&
    dbToTypes[db][field1Type].compatibleWith.includes(field2Type);
  return same || isCompatible;
}

export function getCommentHeight(comment, containerWidth, showComments = true) {
  if (!comment || !showComments) return 0;

  const paddingBottom = 12;
  const borders = 4;

  const span = document.createElement("span");
  span.className = "absolute text-xs px-3 line-clamp-5";

  span.style.width = containerWidth - borders + "px";
  span.textContent = comment;
  span.id = "temp-comment-measure";

  document.body.appendChild(span);
  const height = span.offsetHeight;
  document.body.removeChild(span);

  return height + paddingBottom;
}

export function getTableHeight(table, width, showComments = true) {
  return (
    table.fields.length * tableFieldHeight +
    tableHeaderHeight +
    tableColorStripHeight +
    getCommentHeight(table.comment, width, showComments)
  );
}
