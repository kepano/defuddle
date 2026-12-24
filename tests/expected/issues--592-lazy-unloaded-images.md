```json
{
  "title": "Lazy Loaded Images",
  "author": "",
  "site": "example.com",
  "published": ""
}
```

Images that are lazy-loaded or only declare one dimension should not be discarded as tiny icons unless both axes are known to be small.

![Lazy photo with data-src](https://example.com/images/lazy-real.jpg)

![Lazy photo with data-image-loader](https://example.com/images/loader-real.jpg)

A genuinely small icon with both dimensions under 33 pixels is still removed: .