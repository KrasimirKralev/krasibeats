import { Fragment } from 'react';

/**
 * Text with a path in it, allowed to wrap after each slash: a path has no spaces, and without
 * these break points it wrapped in the middle of a word ("KrasiB / eats"). `<wbr>` adds no
 * character, so the text stays exactly the path.
 */
export function PathText({ text }: { text: string }) {
  return (
    <>
      {text.split('/').map((part, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </>
  );
}
