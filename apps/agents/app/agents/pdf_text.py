"""Prints the text of a PDF. The document agent runs this file as its own program.

Task T15. A PDF of 4 KB can be made to take minutes to read. A separate program can be stopped
after 2 seconds, so a bad PDF never blocks the other claims.
"""

import sys

from pypdf import PdfReader

MAX_PAGES = 5  # a repair quote is short

def main(path: str) -> None:
    pages = PdfReader(path).pages[:MAX_PAGES]
    text = "\n".join(page.extract_text() or "" for page in pages)
    sys.stdout.buffer.write(text.encode("utf-8", "replace"))

if __name__ == "__main__":
    main(sys.argv[1])
