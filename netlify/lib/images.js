// Picks the image URL for one side (front/back) of a jersey record.
//
// Two places an image can live:
//   1. image_url_front / image_url_back: a hosted URL (the older Cloudinary images).
//   2. image_front_file / image_back_file: an Airtable attachment (new images,
//      pulled into Airtable straight from Artlist).
// The URL field wins when it is filled in. Otherwise the attachment is used.
//
// Airtable attachment URLs expire after a few hours, but this runs on every
// request, so the site always gets a fresh one. We use the "large" thumbnail
// (about 512px wide) because the original Artlist PNGs are about 5 MB each.

// Inject Cloudinary auto format/quality + a width cap so the browser gets a
// modern, right-sized image instead of a raw full-res PNG. This cuts image
// bandwidth ~80%, which keeps the free-tier cloud well under its monthly cap —
// an over-cap Cloudinary cloud gets disabled and then every image 401s. Leaves
// non-Cloudinary URLs and already-optimized URLs untouched.
function cldOptimize(url, w = 800) {
  if (!url || !/res\.cloudinary\.com/.test(url)) return url;
  if (/\/upload\/[^/]*\b(?:f_auto|q_auto)\b/.test(url)) return url;
  return url.replace('/upload/', `/upload/f_auto,q_auto,w_${w},c_limit/`);
}

function attachmentUrl(files) {
  if (!Array.isArray(files) || files.length === 0) return '';
  const a = files[0];
  return (a.thumbnails && a.thumbnails.large && a.thumbnails.large.url) || a.url || '';
}

function pickImage(fields, side) {
  const url = fields[`image_url_${side}`];
  if (url) return cldOptimize(url);
  return attachmentUrl(fields[`image_${side}_file`]);
}

module.exports = { cldOptimize, attachmentUrl, pickImage };
