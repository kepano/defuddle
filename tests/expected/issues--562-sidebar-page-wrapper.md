```json
{
  "title": "State",
  "author": "",
  "site": "example.com",
  "published": ""
}
```

Confession time: this chapter packs far too much into one page. It is ostensibly about the State design pattern, but it also covers finite state machines, hierarchical state machines and pushdown automata.

The code samples here leave out a few details that you will have to fill in on your own, but they should still be clear enough to get the big picture.

## We Have All Been There

We are working on a little side-scrolling platformer. Our job is to implement the heroine that is the player avatar in the game world, so she has to respond to user input.

```
void update() {
  if (input == PRESS_B) jump();
}
```

Push the B button and she should jump. Simple enough, until we add ducking and dashing.