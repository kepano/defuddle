```json
{
  "title": "Inspecting Zoomable Figures",
  "author": "Alex Rivera",
  "site": "Example Lab",
  "published": ""
}
```

![](https://example.com/img/diagram-800.webp) ![Architecture diagram](https://example.com/img/diagram-800.png)

Modern image components often wrap progressive images in a lightbox button while keeping the real picture element inside a noscript fallback so servers can stream lightweight placeholders before client hydration runs.

When an extractor strips interactive buttons and noscript tags in a single pass, it must still hoist the real picture and image out of the button before discarding the noscript wrapper and any decorative aria-hidden placeholder images.