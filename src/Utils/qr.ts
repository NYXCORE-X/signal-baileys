/**
 * Terminal QR rendering for Signal provisioning URLs.
 * Uses the optional `qrcode` package when installed; otherwise prints the URL.
 */

/**
 * Print a scannable QR to the terminal.
 * Tries `qrcode` package if installed, otherwise prints a clear link + instructions.
 */
export async function printQRToTerminal(data: string): Promise<void> {
  // Prefer the excellent `qrcode` package when available
  try {
    const QRCode = await import('qrcode')
    const terminal = await QRCode.toString(data, {
      type: 'terminal',
      small: true,
      errorCorrectionLevel: 'M',
    })
    console.log('\n' + terminal)
    console.log('Scan the QR above with Signal → Linked Devices\n')
    return
  } catch {
    // fall through
  }

  // Fallback: box the URL so it's obvious
  const border = '═'.repeat(Math.min(data.length + 4, 72))
  console.log('\n╔' + border + '╗')
  console.log('║  SIGNAL LINK QR (open this URL as QR or paste in a QR generator)  ║')
  console.log('╠' + border + '╣')
  console.log('║  ' + data.slice(0, 68).padEnd(68) + '  ║')
  if (data.length > 68) {
    console.log('║  ' + data.slice(68, 136).padEnd(68) + '  ║')
  }
  console.log('╚' + border + '╝')
  console.log('\nTip: npm i qrcode  →  better terminal QR rendering\n')
  console.log('Or open this URL in any QR generator and scan with Signal.\n')
}

export function isProvisioningUrl(url: string): boolean {
  return url.startsWith('sgnl://') || url.startsWith('https://signal.me')
}
