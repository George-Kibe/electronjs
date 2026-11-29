# AI fixtures (T-AI-01)

Five photos with one clear subject each, and a reference matte per photo. Remove Background must reach a mask
IoU ≥ 0.9 against the matte with every model in `src/shared/models.ts`, on WebAssembly
(`src/renderer/src/engine/ai/segment.test.ts`).

## Photos

All are CC0 on Wikimedia Commons, resized to 640 px on the long side (JPEG, quality 85):

| File | Source | Author | License |
| --- | --- | --- | --- |
| `black-dog.jpg` | [Bavaria Dog 2011 001.JPG](https://commons.wikimedia.org/wiki/File:Bavaria_Dog_2011_001.JPG) | Usien | CC0 |
| `blonde-dog.jpg` | [Blonde dog in grass (Unsplash).jpg](https://commons.wikimedia.org/wiki/File:Blonde_dog_in_grass_(Unsplash).jpg) | Razvan Antonescu | CC0 |
| `cat.jpg` | [Cat is sitting on the wall.jpg](https://commons.wikimedia.org/wiki/File:Cat_is_sitting_on_the_wall.jpg) | Vyshnavi Medicharla | CC0 |
| `mug.jpg` | [Coffee Mug (Unsplash).jpg](https://commons.wikimedia.org/wiki/File:Coffee_Mug_(Unsplash).jpg) | Ryan Holloway | CC0 |
| `teapot.jpg` | [Teapot MET 71093.jpg](https://commons.wikimedia.org/wiki/File:Teapot_MET_71093.jpg) | The Metropolitan Museum of Art (Open Access) | CC0 |

## Reference mattes

`<name>.mask.png` (8-bit grey, the photo's size) were made once with BiRefNet lite (MIT, onnx-community's
fp16 ONNX at commit `de15b22`), a stronger model than the app ships, run with onnxruntime-node on the CPU
through the app's own sampling and post-processing (`engine/ai/segment.ts`), then checked by eye: each
outlines its subject, holes in handles included. They are a fixed standard to measure against: do not
regenerate them to make a test pass.

At the time they were made, IS-Net scored IoU 0.965 / 0.947 / 0.993 / 0.981 / 0.965 and U²-Net small
0.928 / 0.928 / 0.990 / 0.981 / 0.979 (black dog, blonde dog, cat, mug, teapot).
