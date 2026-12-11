'use strict';

const path = require('path');
const packager = require('@electron/packager').packager;

packager({
  dir: path.resolve(__dirname, '..'),
  name: 'PlugOut',
  platform: 'win32',
  arch: 'x64',
  out: path.resolve(__dirname, '..', 'dist'),
  overwrite: true,
  asar: false,
  prune: true,
  icon: path.resolve(__dirname, '..', 'PlugOut.ico'),
  ignore: [
    /^\/(\.git|dist|node_modules|\.cloud-attachments|\.freebuff|test)(\/|$)/
  ]
}).then(function (paths) {
  console.log('Packaged: ' + paths.join(', '));
}).catch(function (err) {
  console.error(err);
  process.exit(1);
});
