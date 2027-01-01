import {test,expect} from '@playwright/test'
test.use({userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SeansWindows/2.1'})
test('Микрофон, уровень и проверка сети в приложении',async({page})=>{
  await page.goto('./')
  await page.getByText('Звук и связь').click()
  await page.getByText('Проверить микрофон').click()
  await expect.poll(()=>page.locator('meter').evaluate((m:HTMLMeterElement)=>m.value)).toBeGreaterThan(0)
  await page.getByText('Остановить проверку').click()
  await expect(page.locator('meter')).toHaveJSProperty('value',0)
  await page.getByText('Проверить связь').click()
  await expect(page.getByText(/Доступно узлов|Узлы недоступны/)).toBeVisible()
  console.log(await page.getByText(/Доступно узлов|Узлы недоступны/).innerText())
})
