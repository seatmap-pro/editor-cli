export type SignInResult = 'signed-in' | 'cancelled' | 'failed' | 'unexpected';

const TEXTS: Record<SignInResult, { title: string; text: string }> = {
  'signed-in': {
    title: 'Signed in',
    text: 'The command that started it shows the result. You can close this tab.',
  },
  cancelled: {
    title: 'Sign-in cancelled',
    text: 'The Seatmap command-line tool got no access. You can close this tab.',
  },
  failed: {
    title: 'Sign-in failed',
    text: 'The command that started it shows the reason. You can close this tab.',
  },
  unexpected: {
    title: 'Nothing to sign in to',
    text: 'No "seatmap login" is waiting for this page. Run it again and use the link it opens.',
  },
};

export function resultPage(result: SignInResult): string {
  const { title, text } = TEXTS[result];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<title>${title} - Seatmap.pro</title>
<style>
body { display: grid; min-height: 100vh; margin: 0; place-content: center; padding: 0 24px; box-sizing: border-box; font: 16px/1.5 system-ui, sans-serif; text-align: center; }
h1 { margin: 0 0 8px; font-size: 24px; }
p { margin: 0; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${text}</p>
</main>
<script>history.replaceState(null, '', '/');</script>
</body>
</html>
`;
}
