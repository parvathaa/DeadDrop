// Inlines CSS, ggwave and app code into one offline file: dist/dead_drop.html
const fs = require('fs');
const read = f => fs.readFileSync(__dirname + '/' + f, 'utf8');
let html = read('index.html');
html = html.replace('<link rel="stylesheet" href="src/styles.css">', () => '<style>\n' + read('src/styles.css') + '</style>');
html = html.replace('<script src="vendor/ggwave.js"></script>', () => '<script>\n' + read('vendor/ggwave.js') + '\n</script>');
html = html.replace('<script src="src/app.js"></script>', () => '<script>\n' + read('src/app.js') + '\n</script>');
fs.mkdirSync(__dirname + '/dist', {recursive: true});
fs.writeFileSync(__dirname + '/dist/dead_drop.html', html);
console.log('Built dist/dead_drop.html', (html.length / 1024).toFixed(0) + ' KB');
