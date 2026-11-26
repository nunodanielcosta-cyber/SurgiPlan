"""Gera fixtures DICOM sintéticas (imagem tipo TAC, HU com sinal) em várias sintaxes de transferência."""
import sys, os, numpy as np, pydicom, gdcm
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import (ExplicitVRLittleEndian, RLELossless, JPEGLSLossless, JPEG2000Lossless,
                         JPEGLosslessSV1, generate_uid, CTImageStorage)
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
H, W = 96, 112
y, x = np.mgrid[0:H, 0:W]
img = np.full((H, W), -1000, np.int16)
body = ((x - 56) / 46) ** 2 + ((y - 48) / 40) ** 2 < 1
img[body] = -90
img[((x - 56) / 38) ** 2 + ((y - 50) / 32) ** 2 < 1] = 45
img[((x - 56) / 10) ** 2 + ((y - 62) / 9) ** 2 < 1] = 1200
img[((x - 56) / 5) ** 2 + ((y - 34) / 5) ** 2 < 1] = -990
rng = np.random.default_rng(1)
img = (img + rng.integers(-15, 16, img.shape)).astype(np.int16)
np.save(os.path.join(out, 'expected.npy'), img)
img.astype('<i2').tofile(os.path.join(out, 'expected.i16'))

def base():
    ds = Dataset(); ds.file_meta = FileMetaDataset()
    ds.file_meta.MediaStorageSOPClassUID = CTImageStorage
    ds.file_meta.MediaStorageSOPInstanceUID = generate_uid()
    ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds.SOPClassUID = CTImageStorage; ds.SOPInstanceUID = ds.file_meta.MediaStorageSOPInstanceUID
    ds.Modality = 'CT'; ds.SeriesInstanceUID = '1.2.3.4'; ds.InstanceNumber = 1
    ds.ImagePositionPatient = [0, 0, 0]; ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [0.8, 0.8]; ds.SamplesPerPixel = 1; ds.PhotometricInterpretation = 'MONOCHROME2'
    ds.Rows, ds.Columns = H, W; ds.BitsAllocated = 16; ds.BitsStored = 16; ds.HighBit = 15
    ds.PixelRepresentation = 1; ds.RescaleIntercept = 0; ds.RescaleSlope = 1
    ds.PixelData = img.tobytes()
    return ds

raw = os.path.join(out, 'raw.dcm'); base().save_as(raw, enforce_file_format=True)
for name, uid in [('rle', RLELossless), ('jls', JPEGLSLossless), ('j2k', JPEG2000Lossless)]:
    ds = base(); ds.compress(uid); ds.save_as(os.path.join(out, name + '.dcm'), enforce_file_format=True)
# JPEG Lossless SV1 com GDCM
r = gdcm.ImageReader(); r.SetFileName(raw); assert r.Read()
ch = gdcm.ImageChangeTransferSyntax(); ch.SetTransferSyntax(gdcm.TransferSyntax(gdcm.TransferSyntax.JPEGLosslessProcess14_1))
ch.SetInput(r.GetImage()); assert ch.Change()
w = gdcm.ImageWriter(); w.SetFileName(os.path.join(out, 'jpegll.dcm')); w.SetFile(r.GetFile()); w.SetImage(ch.GetOutput()); assert w.Write()
for f in sorted(os.listdir(out)):
    if f.endswith('.dcm'):
        d = pydicom.dcmread(os.path.join(out, f)); a = d.pixel_array
        print(f, d.file_meta.TransferSyntaxUID, os.path.getsize(os.path.join(out, f)), 'ok' if np.array_equal(a.astype(np.int16), img) else 'MISMATCH')
