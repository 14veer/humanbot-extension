HUMAN BOT ARROWS

1. Unzip this folder somewhere permanent.
2. chrome://extensions (or edge://extensions) > Developer mode > Load unpacked > pick this folder.
3. Open a chess.com or lichess.org game and reload the tab.
   The red arrow is the engine's move for the side to move.
   A faded arrow means the engine has not answered for the current position yet.

Settings are in the toolbar popup: arrow on/off, Elo 800-1500.
"Test engine" runs three fixed positions without touching the page.
"Dump ABI" lists the engine's exported functions and their argument counts.
"Probe calls" tries seven ways of calling the engine on the start position.

Works on chess.com, lichess.org and 14veer.github.io/chess-review.
Castling rights are guessed from king and rook squares; en passant is omitted.
