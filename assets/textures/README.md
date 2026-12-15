# Room textures

Edit the original PNGs. The room requests the lossless WebP files first and falls back to PNG if a request or decode fails. To refresh the WebP copies with libwebp, run this from the site root.

```sh
for image in assets/textures/*.png; do
  cwebp -lossless -exact -metadata all -m 6 -q 100 "$image" -o "${image%.png}.webp"
done
```
