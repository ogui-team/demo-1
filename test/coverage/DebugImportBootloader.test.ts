console.log('DEBUG: debug bootloader test file loaded')

globalThis.describe('debug import bootloader', () => {
  globalThis.it('imports bootloader module', async () => {
    console.log('DEBUG: inside test before import')
    const bootloader = await import('../../client/src/bootloader.menu')
    console.log('DEBUG: bootloader imported', !!bootloader)
  })
})
