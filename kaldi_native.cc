// CPU-only resident Kaldi inference. Both neural heads share one computation.
#include <algorithm>
#include <fstream>
#include <iostream>
#include <memory>
#include <sstream>
#include "base/kaldi-common.h"
#include "base/timer.h"
#include "util/common-utils.h"
#include "feat/wave-reader.h"
#include "feat/feature-mfcc.h"
#include "nnet3/am-nnet-simple.h"
#include "nnet3/nnet-utils.h"
#include "nnet3/nnet-compute.h"
#include "nnet3/nnet-optimize.h"
#include "decoder/decodable-matrix.h"
#include "decoder/decoder-wrappers.h"

int main(int argc, char **argv) {
  using namespace kaldi;
  using namespace kaldi::nnet3;
  try {
    ParseOptions po("Resident CPU MFCC + dual-head inference + optional decoding.\nUsage: kaldi-native [MFCC options] model-directory\nstdin: wav-path<TAB>output-directory<TAB>score|transcribe|both\n");
    MfccOptions mfcc_opts;
    mfcc_opts.Register(&po);
    po.Read(argc, argv);
    if (po.NumArgs() != 1) return 1;
    mfcc_opts.frame_opts.dither = 0;
    const std::string dir = po.GetArg(1);
    TransitionModel trans_model;
    AmNnetSimple am;
    {
      bool binary;
      Input input(dir + "/final.mdl", &binary);
      trans_model.Read(input.Stream(), binary);
      am.Read(input.Stream(), binary);
    }
    Nnet &nnet = am.GetNnet();
    SetBatchnormTestMode(true, &nnet);
    SetDropoutTestMode(true, &nnet);
    CollapseModel(CollapseModelConfig(), &nnet);
    int32 left, right;
    ComputeSimpleNnetContext(nnet, &left, &right);
    CachingOptimizingCompilerOptions cache_opts;
    cache_opts.cache_capacity = 4;
    CachingOptimizingCompiler compiler(nnet, cache_opts);
    Mfcc mfcc(mfcc_opts);
    std::unique_ptr<fst::Fst<fst::StdArc>> graph;
    std::unique_ptr<fst::SymbolTable> words;
    std::cout << "READY" << std::endl;
    std::string line;
    while (std::getline(std::cin, line)) {
      if (line == "QUIT") break;
      try {
        Timer total;
        std::stringstream fields(line);
        std::string wav, out, mode;
        if (!std::getline(fields, wav, '\t') || !std::getline(fields, out, '\t') ||
            !std::getline(fields, mode) || wav.empty() || out.empty())
          throw std::runtime_error("Invalid worker request");
        KALDI_LOG << "[features] Computing deterministic 40-dimensional MFCCs";
        WaveData wave;
        { Input input(wav); wave.Read(input.Stream()); }
        Matrix<BaseFloat> features;
        mfcc.ComputeFeatures(wave.Data().Row(0), wave.SampFreq(), 1.0, &features);
        if (features.NumRows() == 0) throw std::runtime_error("No feature frames");
        { BaseFloatMatrixWriter writer("ark:" + out + "/features.ark"); writer.Write("recording", features); }
        const double feature_secs = total.Elapsed();
        const int32 frames = features.NumRows();
        Matrix<BaseFloat> padded(frames + left + right, features.NumCols());
        for (int32 i = -left; i < frames + right; ++i)
          padded.Row(i + left).CopyFromVec(features.Row(std::max(0, std::min(frames - 1, i))));
        ComputationRequest request;
        request.need_model_derivative = false;
        request.store_component_stats = false;
        request.inputs.push_back(IoSpecification("input", -left, frames + right));
        std::vector<Index> output_indexes;
        for (int32 t = 0; t < frames; t += 3) output_indexes.push_back(Index(0, t, 0));
        request.outputs.push_back(IoSpecification("output", output_indexes, false));
        request.outputs.push_back(IoSpecification("output-xent", output_indexes, false));
        KALDI_LOG << "[inference] Shared network pass, " << frames << " input frames, two output heads";
        auto computation = compiler.Compile(request);
        NnetComputer computer(NnetComputeOptions(), *computation, nnet, nullptr);
        CuMatrix<BaseFloat> input(padded);
        computer.AcceptInput("input", &input);
        computer.Run();
        Matrix<BaseFloat> chain(computer.GetOutput("output"));
        Matrix<BaseFloat> xent(computer.GetOutput("output-xent"));
        { BaseFloatMatrixWriter writer("ark:" + out + "/chain.ark"); writer.Write("recording", chain); }
        { BaseFloatMatrixWriter writer("ark:" + out + "/xent.ark"); writer.Write("recording", xent); }
        const double inference_secs = total.Elapsed() - feature_secs;
        double decode_secs = 0;
        if (mode != "score") {
          Timer decode_timer;
          if (!graph) {
            KALDI_LOG << "[decode] Loading Mandarin vocabulary graph (retained for later requests)";
            graph.reset(fst::ReadFstKaldiGeneric(dir + "/graph/HCLG.fst"));
            words.reset(fst::SymbolTable::ReadText(dir + "/graph/words.txt"));
          }
          LatticeFasterDecoderConfig config;
          LatticeFasterDecoder decoder(*graph, config);
          DecodableMatrixScaledMapped decodable(trans_model, chain, 1.0);
          CompactLatticeWriter lattice("ark:" + out + "/lattice.ark");
          LatticeWriter unused;
          Int32VectorWriter word_writer("ark,t:" + out + "/word-ids.txt");
          Int32VectorWriter alignment_writer("ark,t:" + out + "/decoded-alignment.txt");
          double like;
          if (!DecodeUtteranceLatticeFaster(decoder, decodable, trans_model, words.get(),
                "recording", 1.0, true, true, &alignment_writer, &word_writer,
                &lattice, &unused, &like))
            throw std::runtime_error("No decoding path");
          decode_secs = decode_timer.Elapsed();
        }
        KALDI_LOG << "[inference] Finished in " << total.Elapsed() << " seconds";
        std::cout << "DONE\t" << frames << '\t' << chain.NumRows() << '\t'
                  << feature_secs << '\t' << inference_secs << '\t' << decode_secs << std::endl;
      } catch (const std::exception &error) {
        std::cerr << "Request failed: " << error.what() << std::endl;
        std::cout << "ERROR" << std::endl;
      }
    }
  } catch (const std::exception &error) {
    std::cerr << error.what() << std::endl;
    return 1;
  }
  return 0;
}
