import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor, registerPlugin } from '@capacitor/core';
const NovaSave = registerPlugin('NovaSave');
window.NovaNative = { Filesystem, Directory, Share, Capacitor, NovaSave };
